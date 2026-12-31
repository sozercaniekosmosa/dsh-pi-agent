/**
 * dsh-pi-subagent — a DSH subagent provider whose child is the Pi coding agent.
 *
 * Each accepted run spawns `pi -p <task>` (print mode) in the delegating
 * session's workspace and returns the final assistant text as the run's
 * output. The child runs to completion and exits — a one-shot, out-of-process
 * engine, exactly like DSH's own `subagent-claude-code` and `subagent-codex`
 * bridges, but for the Pi coding agent.
 *
 * The child is a bare `pi` process: it loads its own system prompt, its four
 * tools, and the workspace's context files (`AGENTS.md`/`CLAUDE.md`). Nothing
 * from the parent conversation, persona, or tool surface crosses the process
 * boundary — `inheritsParentContext: false`, zero prompt collision.
 *
 * Mount alongside the delegation tool and select it by config:
 *
 * ```yaml
 * - id: subagent-pi
 *   name: 'dsh-pi-agent/subagent'
 *   config:
 *     providerName: pi
 *
 * - id: tool-subagent
 *   name: '@deepseek-ai/dsh-tool-subagent'
 *   config:
 *     provider: pi          # pi as the delegation engine
 *     toolName: subagent
 *     backgroundMode: one-shot
 *     maxDepth: 'provider-managed'
 * ```
 */

import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import { piSpawnSpec } from './spawn-pi.ts'
import { excludeToolsArgs, extractRawExcludeTools, normalizeExcludeTools } from './tool-list.ts'
import z from '@deepseek-ai/schemastery'
import { type ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {
  ResolvedSubagentStartRequest,
  SubagentCapabilities,
  SubagentProvider,
  SubagentResult,
  SubagentRun,
} from '@deepseek-ai/dsh-subagent'

export const name = 'subagent-pi'

export const inject = ['subagents']

/** Config: how to spawn and drive the child pi process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `pi`). Must be unique per mounted instance. */
  providerName?: string
  /** Pi executable (default `pi`, resolved from PATH; or an absolute path). */
  piPath?: string
  /** Pi model route (`provider/model`). Omit for pi's configured default. */
  model?: string
  /** Working-directory override; omit to inherit the delegating parent session's cwd. */
  cwd?: string
  /** Extra arguments passed to every pi invocation (e.g. `['--no-context-files']`). */
  args?: string[]
  /**
   * Tool names or glob patterns excluded from each `pi -p` run
   * (`--exclude-tools`). Additive: when set, it is merged with any
   * `--exclude-tools` / `-xt` flags already present in `args` (and those raw
   * flags are replaced by one canonical flag). Default: none.
   */
  excludeTools?: string[]
  /** Maximum wall-clock time for one run in ms (default 600000 = 10 minutes). */
  timeoutMs?: number
}

export const Config = z.object({
  providerName: z.string(),
  piPath: z.string(),
  model: z.string(),
  cwd: z.string(),
  args: z.array(z.string()),
  excludeTools: z.array(z.string()),
  timeoutMs: z.number(),
}) as unknown as z<Config>

/** Flatten the request prompt blocks into the single text task for `pi -p`. */
function promptText(prompt: readonly ContentBlock[]): string {
  return prompt
    .map(block => (block.type === 'text' ? block.text : ''))
    .filter(text => text.length > 0)
    .join('\n')
    .trim()
}

/** Resolve the child cwd: configured override, else the parent session's cwd. */
function resolveCwd(configured: string | undefined, request: ResolvedSubagentStartRequest): string {
  if (configured !== undefined && configured !== '') return configured
  const parentCwd = request.parent.session.header.cwd
  if (parentCwd === undefined) {
    throw new Error('subagent-pi: parent session has no cwd and no cwd override is configured')
  }
  return parentCwd
}

/**
 * Build the argv for one `pi -p <task>` delegation. Exported for tests.
 *
 * `excludeTools` is additive. When it is empty the raw `args` are passed
 * through byte-for-byte (legacy behavior, including a hand-written
 * `--exclude-tools`). When it is non-empty, raw `--exclude-tools` / `-xt`
 * pairs are removed from `args` and their values are merged with the typed
 * list into one trailing `--exclude-tools` flag, so the two sources can never
 * silently shadow each other. `--` terminates option scanning: the merged
 * flag is placed before it.
 */
export function buildSubagentArgs(
  config: Pick<Config, 'args' | 'excludeTools' | 'model'>,
  task: string,
): string[] {
  const raw = config.args ?? []
  const typed = normalizeExcludeTools(config.excludeTools)
  let passed = [...raw]
  let excluded: string[] = []
  let terminator = -1
  if (typed.length > 0) {
    const scan = extractRawExcludeTools(raw)
    if (scan.dangling) {
      throw new Error('subagent-pi: args ends with --exclude-tools/-xt without a value')
    }
    passed = scan.args
    terminator = scan.terminator
    // Raw flags come first in the original argv, so keep that order, then the
    // typed option; duplicates collapse in normalizeExcludeTools.
    excluded = normalizeExcludeTools([...scan.values, ...typed])
  }
  const extra: string[] = [...excludeToolsArgs(excluded)]
  if (config.model !== undefined && config.model !== '') {
    extra.push('--model', config.model)
  }
  // Options must precede a raw `--` terminator, otherwise Pi treats them as
  // message text. Without one, they simply go after the raw arguments. With
  // an empty typed list the legacy argv is kept exactly as it was.
  if (terminator === -1) passed.push(...extra)
  else passed.splice(terminator, 0, ...extra)
  return ['-p', ...passed, task]
}

class PiSubagentProvider implements SubagentProvider {
  // `outputSchema` was a required capability in DSH 0.3 and was removed from
  // the interface in 0.4. Report it as false for 0.3 hosts; extra fields are
  // harmless on 0.4.
  readonly capabilities = {
    agentOptions: false,
    agentPreset: false,
    outputSchema: false,
    depthLimit: false,
  } as unknown as SubagentCapabilities
  // The child is a fresh pi process: no parent conversation crosses the boundary.
  readonly inheritsParentContext = false

  constructor(
    readonly name: string,
    private readonly ctx: Context,
    private readonly config: Required<Pick<Config, 'piPath' | 'timeoutMs'>> & Config,
  ) {}

  async start(request: ResolvedSubagentStartRequest): Promise<SubagentRun> {
    const task = promptText(request.prompt)
    if (task.length === 0) {
      // The seam validates a non-empty prompt before start, but a prompt of
      // only non-text blocks would still flatten to nothing — fail loud.
      throw new Error('subagent-pi: request prompt contains no text')
    }

    const cwd = resolveCwd(this.config.cwd, request)
    const id = SessionId(`pi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`)

    const args = buildSubagentArgs(this.config, task)

    // Provider-owned cancellation: dispose() and the request's abort signal
    // both funnel into one controller, so the run settles as 'aborted' either way.
    const controller = new AbortController()
    const onParentAbort = (): void => { controller.abort() }
    if (request.signal.aborted) controller.abort()
    else request.signal.addEventListener('abort', onParentAbort, { once: true })

    const result = (async (): Promise<SubagentResult> => {
      try {
        const output = await this.runPi(args, cwd, controller.signal)
        return { output: output.length > 0 ? [{ type: 'text', text: output }] : [], stopReason: 'completed' }
      } catch (error: unknown) {
        if (controller.signal.aborted) return { output: [], stopReason: 'aborted' }
        const message = error instanceof Error ? error.message : String(error)
        this.ctx.logger.warn(`subagent-pi "${this.name}": child run failed: ${message}`)
        return { output: [], stopReason: 'error', diagnostic: message.slice(0, 4096) }
      } finally {
        request.signal.removeEventListener('abort', onParentAbort)
      }
    })()

    return {
      id,
      result,
      dispose: async () => {
        controller.abort()
        await result
      },
    }
  }

  /** Spawn `pi -p`, capture stdout, and enforce the wall-clock timeout. */
  private runPi(args: string[], cwd: string, signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      const spec = piSpawnSpec(this.config.piPath, args)
      const child = spawn(spec.command, spec.args, {
        cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
        shell: spec.shell,
        ...(spec.windowsVerbatimArguments === undefined ? {} : { windowsVerbatimArguments: spec.windowsVerbatimArguments }),
      })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        reject(new Error(`subagent-pi: timed out after ${this.config.timeoutMs}ms`))
      }, this.config.timeoutMs)

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => { stdout += chunk })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => { stderr += chunk })
      child.on('error', error => { clearTimeout(timer); reject(error) })
      child.on('close', (code, killSignal) => {
        clearTimeout(timer)
        if (signal.aborted) {
          reject(new Error('aborted'))
        } else if (code === 0) {
          resolve(stdout.trim())
        } else {
          const detail = stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 512)
          reject(new Error(`pi exited with code ${String(code)}${killSignal === null ? '' : ` (signal ${killSignal})`}${detail === '' ? '' : `: ${detail}`}`))
        }
      })
    })
  }
}

export function apply(ctx: Context, config: Config): void {
  const providerName = config.providerName === undefined || config.providerName === '' ? 'pi' : config.providerName
  const timeoutMs = config.timeoutMs === undefined ? 600000 : config.timeoutMs
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('subagent-pi: timeoutMs must be a positive finite number')
  }
  const provider = new PiSubagentProvider(providerName, ctx, {
    ...config,
    piPath: config.piPath === undefined || config.piPath === '' ? 'pi' : config.piPath,
    timeoutMs,
  })
  ctx.subagents.registerProvider(provider)
}
