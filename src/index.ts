/**
 * dsh-pi-agent — DeepSeek Harness plugin that runs the Pi coding agent loop
 * inside DSH's frontend.
 *
 * Two forms:
 *
 * - **Mode-aware (default).** The plugin registers a `pi` Agent preset next to
 *   the shipped modes and wraps the native `agent-loop` factory. A session
 *   created under the `pi` mode runs on a headless `pi --mode rpc` child;
 *   every other mode (Standard, PTC, Minimal, Creator, …) keeps DSH's own
 *   loop. The native `agent-loop` row must stay enabled.
 * - **Legacy Pi-only.** With `modeAware: false` — or when the native loop row
 *   is disabled — the plugin registers the Pi factory directly, so every
 *   session runs on Pi.
 *
 * Mount in the profile patch layer (cordis.patch.yml):
 *
 * ```yaml
 * - insert:
 *     - id: pi-agent
 *       name: 'dsh-pi-agent'
 *       config:
 *         piPath: 'pi'                      # or an absolute path
 *         cwd: '/path/to/your/project'
 *         model: 'provider/model'           # e.g. anthropic/claude-sonnet-4-5
 *         # presetName: 'Режим PI'          # roster label
 *         # presetId: 'pi'                  # preset identity
 *         # registerPreset: true            # add the mode to the picker
 *         # modeAware: true                 # false = Pi for every session
 * ```
 */

import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { PiAgentFactory } from './factory.ts'
import {
  afterLoaderSettles,
  getService,
  installModeDispatcher,
  nativeAgentFactory,
  registerPiPreset,
} from './mode.ts'

export { buildPiSessionFile } from './history.ts'
export type {
  BuildPiSessionFileOptions,
  PiMessage,
  PiMessageEntry,
  PiSessionHeader,
} from './history.ts'
export {
  getService,
  installModeDispatcher,
  ModeAwareAgentFactory,
  nativeAgentFactory,
  registerPiPreset,
} from './mode.ts'

export const name = 'pi-agent'

// Mirror the native agent-loop's service declarations: an Agent scope created
// under this plugin inherits these injects, so host plugins that extend an
// agent scope (for example dsh-cua) can read `tools` / `systemPrompt` through
// the Agent's ctx exactly as they do for DSH's own loop.
export const inject = [
  'sessions',
  'agents',
  'sessionData',
  'tools',
  'systemPrompt',
  'llm',
  'sessionProjections',
]

export interface Config {
  /** Pi executable; defaults to `pi` on PATH. */
  piPath?: string
  /** Working directory for Pi sessions. Defaults to process.cwd(). */
  cwd?: string
  /** Pi model route (`provider/model`, e.g. `anthropic/claude-sonnet-4-5`). */
  model?: string
  /**
   * Pi tool names or glob patterns (e.g. `['subagent', 'mcp__*']`) hidden from
   * the model. Forwarded to every `pi --mode rpc` child as
   * `--exclude-tools`; Pi decides which registered tools match. Default: none.
   */
  excludeTools?: string[]
  /** Protocol diagnostics; written to `<os tmpdir>/dsh-pi-agent.log`. */
  debug?: boolean
  /** Route only the `pi` preset to Pi and keep the native loop for all other modes. Default true. */
  modeAware?: boolean
  /** Preset id added to the agent-preset roster (default `pi`). */
  presetId?: string
  /** Preset display name (default `Режим PI`). */
  presetName?: string
  /** Preset description shown in the mode picker. */
  presetDescription?: string
  /** Preset sort order (default 10, after the shipped presets). */
  presetOrder?: number
  /** Register the preset in the picker (default true). */
  registerPreset?: boolean
  /** Engine for sessions that name no preset (default `native`). */
  fallbackEngine?: 'pi' | 'native'
}

export const Config = z.object({
  piPath: z.string(),
  cwd: z.string(),
  model: z.string(),
  excludeTools: z.array(z.string()),
  debug: z.boolean(),
  modeAware: z.boolean(),
  presetId: z.string(),
  presetName: z.string(),
  presetDescription: z.string(),
  presetOrder: z.number(),
  registerPreset: z.boolean(),
  fallbackEngine: z.union([z.const('pi'), z.const('native')]),
}) as unknown as z<Config>

export function apply(ctx: Context, config: Config): void {
  const debug = config.debug === true
  const trace = (line: string): void => {
    if (!debug) return
    const entry = `${new Date().toISOString()} ${line}`
    try {
      appendFileSync(join(tmpdir(), 'dsh-pi-agent.log'), `${entry}\n`)
    } catch { /* diagnostics must never break the plugin */ }
    console.error(`[dsh-pi-agent] ${line}`)
  }
  trace(`apply entered config=${JSON.stringify(config)}`)
  try {
    const cwd = config.cwd ?? process.cwd()
    const logger = (line: string): void => {
      trace(`[pi] ${line}`)
    }
    const factory = new PiAgentFactory({
      piPath: config.piPath,
      cwd,
      model: config.model,
      excludeTools: config.excludeTools,
      logger,
      trace,
    }, ctx)

    // Legacy form: one factory for every session. Kept for deployments that
    // disable the native agent-loop row and genuinely want Pi everywhere.
    if (config.modeAware === false) {
      ctx.agents.setFactory(factory)
      trace('factory registered (pi loop active for every session)')
      return
    }

    const presetId = config.presetId ?? 'pi'
    let installed = false
    let nativeReady = false
    let presetStarted = false
    try {
      ctx.effect(() => () => { trace('plugin context disposed') }, 'pi-mode.lifecycle')
    } catch { /* lifecycle trace is best-effort */ }
    const startPreset = (): void => {
      if (!nativeReady || config.registerPreset === false || presetStarted) return
      // The desktop composition may publish `agentLoop` before the preset
      // registry has finished initializing. Do not drop the registration in
      // that window: wait for `agentPresets` and register as soon as it exists.
      if (getService(ctx, 'agentPresets') === undefined) return
      presetStarted = true
      void registerPiPreset(ctx, {
        id: presetId,
        name: config.presetName ?? 'Режим PI',
        description: config.presetDescription
          ?? 'Запускает сессию на движке Pi (pi --mode rpc). Другие режимы используют стандартный движок DSH.',
        // Shipped DSH presets occupy orders 1-5 (cordis = 5); start after
        // them so the PI entry sorts next to, not inside, the stock list.
        order: config.presetOrder ?? 10,
        trace,
      }).catch((error: unknown) => {
        trace(`PI mode preset registration failed: ${String(error)}`)
      })
    }
    const injectService = (service: string, callback: () => void): void => {
      try {
        const inject = (ctx as unknown as {
          inject(deps: string[], callback: () => void): unknown
        }).inject
        if (typeof inject === 'function') {
          inject.call(ctx, [service], callback)
          return
        }
      } catch (error: unknown) {
        trace(`${service} inject wait failed: ${String(error)}`)
      }
      callback()
    }
    const install = (native: ReturnType<typeof nativeAgentFactory>): void => {
      if (installed) return
      try {
        ctx.fiber.assertActive()
      } catch {
        // Startup/--help may tear the tree down before the loader settles.
        trace('context inactive; skipping mode setup')
        return
      }
      installed = true
      trace(`installing mode setup native=${native === undefined ? 'absent' : 'present'}`)
      if (native === undefined) {
        // No native loop to share the process with. The mode picker cannot
        // switch engines here, so keep the old Pi-only behavior.
        ctx.agents.setFactory(factory)
        trace('native agent-loop absent; falling back to Pi for every session')
        return
      }
      installModeDispatcher(ctx, {
        piPresetId: presetId,
        fallback: config.fallbackEngine ?? 'native',
        pi: factory,
        trace,
      })
      nativeReady = true
      startPreset()
      trace(`mode-aware routing active (preset '${presetId}')`)
    }

    if (config.registerPreset !== false) {
      injectService('agentPresets', () => {
        trace('agentPresets service became available')
        startPreset()
      })
    }

    // Install synchronously when the native loop row is already active: other
    // startup plugins (e.g. the headless runner) await the loader and may
    // create a session in the same tick the loader settles.
    const immediate = nativeAgentFactory(ctx)
    if (immediate !== undefined) {
      install(immediate)
      return
    }
    // Otherwise react as soon as the native `agentLoop` service is published.
    // This is earlier and more reliable than waiting for the whole loader tree
    // to settle (desktop boot may dispose a short-lived startup context).
    injectService('agentLoop', () => {
      trace('agentLoop service became available')
      install(nativeAgentFactory(ctx))
    })
    // Legacy fallback: no native loop row at all, or service never appeared.
    afterLoaderSettles(ctx, (native) => {
      trace(`loader settled native=${native === undefined ? 'absent' : 'present'}`)
      install(native)
      startPreset()
    }, trace)
  } catch (error: unknown) {
    trace(`apply failed: ${String(error)}`)
    throw error
  }
}

// Re-export the subagent provider entry under a distinct subpath:
// a profile mounts it as `dsh-pi-agent/subagent` so the loop plugin and the
// delegation provider stay independently toggleable rows.
export {
  name as subagentName,
  inject as subagentInject,
  Config as SubagentConfig,
  apply as subagentApply,
} from './subagent.ts'
export type { Config as SubagentPluginConfig } from './subagent.ts'
