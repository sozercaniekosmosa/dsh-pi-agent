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
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
export { buildPiSessionFile } from './history.ts';
export type { BuildPiSessionFileOptions, PiMessage, PiMessageEntry, PiSessionHeader, } from './history.ts';
export { getService, installModeDispatcher, ModeAwareAgentFactory, nativeAgentFactory, registerPiPreset, } from './mode.ts';
export declare const name = "pi-agent";
export declare const inject: string[];
export interface Config {
    /** Pi executable; defaults to `pi` on PATH. */
    piPath?: string;
    /** Working directory for Pi sessions. Defaults to process.cwd(). */
    cwd?: string;
    /** Pi model route (`provider/model`, e.g. `anthropic/claude-sonnet-4-5`). */
    model?: string;
    /**
     * Pi tool names or glob patterns (e.g. `['subagent', 'mcp__*']`) hidden from
     * the model. Forwarded to every `pi --mode rpc` child as
     * `--exclude-tools`; Pi decides which registered tools match. Default: none.
     */
    excludeTools?: string[];
    /** Protocol diagnostics; written to `<os tmpdir>/dsh-pi-agent.log`. */
    debug?: boolean;
    /** Route only the `pi` preset to Pi and keep the native loop for all other modes. Default true. */
    modeAware?: boolean;
    /** Preset id added to the agent-preset roster (default `pi`). */
    presetId?: string;
    /** Preset display name (default `Режим PI`). */
    presetName?: string;
    /** Preset description shown in the mode picker. */
    presetDescription?: string;
    /** Preset sort order (default 10, after the shipped presets). */
    presetOrder?: number;
    /** Register the preset in the picker (default true). */
    registerPreset?: boolean;
    /** Engine for sessions that name no preset (default `native`). */
    fallbackEngine?: 'pi' | 'native';
}
export declare const Config: z<Config>;
export declare function apply(ctx: Context, config: Config): void;
export { name as subagentName, inject as subagentInject, Config as SubagentConfig, apply as subagentApply, } from './subagent.ts';
export type { Config as SubagentPluginConfig } from './subagent.ts';
