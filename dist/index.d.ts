/**
 * dsh-pi-agent — DeepSeek Harness plugin that runs the Pi coding agent loop
 * inside DSH's frontend.
 *
 * The plugin registers an `AgentFactory` through `ctx.agents.setFactory`, so
 * every new session the frontend creates is driven by a headless
 * `pi --mode rpc` child process instead of DSH's own `dsh-agent-loop`.
 *
 * Pluggable by configuration: the default loop stays registered underneath;
 * disable this plugin's entry (or remove the profile patch that inserts it)
 * and DSH's own loop is active again immediately.
 *
 * Mount in the profile patch layer (cordis.patch.yml):
 *
 * ```yaml
 * # Use the Pi loop for all new sessions.
 * - insert:
 *     - id: pi-agent
 *       name: 'dsh-pi-agent'
 *       config:
 *         piPath: 'pi'                      # or an absolute path
 *         cwd: '/path/to/your/project'
 *         model: 'provider/model'           # e.g. anthropic/claude-sonnet-4-5
 * # Fall back to DSH's own loop: disable this entry and re-enable agent-loop.
 * # - id: pi-agent
 * #   disabled: true
 * ```
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
export { buildPiSessionFile } from './history.ts';
export type { BuildPiSessionFileOptions, PiMessage, PiMessageEntry, PiSessionHeader, } from './history.ts';
export declare const name = "pi-agent";
export declare const inject: string[];
export interface Config {
    /** Pi executable; defaults to `pi` on PATH. */
    piPath?: string;
    /** Working directory for Pi sessions. Defaults to process.cwd(). */
    cwd?: string;
    /** Pi model route (`provider/model`, e.g. `anthropic/claude-sonnet-4-5`). */
    model?: string;
    /** Protocol diagnostics; written to `<os tmpdir>/dsh-pi-agent.log`. */
    debug?: boolean;
}
export declare const Config: z<Config>;
export declare function apply(ctx: Context, config: Config): void;
export { name as subagentName, inject as subagentInject, Config as SubagentConfig, apply as subagentApply, } from './subagent.ts';
export type { Config as SubagentPluginConfig } from './subagent.ts';
