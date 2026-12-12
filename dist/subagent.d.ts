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
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
export declare const name = "subagent-pi";
export declare const inject: string[];
/** Config: how to spawn and drive the child pi process. */
export interface Config {
    /** Provider name on `ctx.subagents` (default `pi`). Must be unique per mounted instance. */
    providerName?: string;
    /** Pi executable (default `pi`, resolved from PATH; or an absolute path). */
    piPath?: string;
    /** Pi model route (`provider/model`). Omit for pi's configured default. */
    model?: string;
    /** Working-directory override; omit to inherit the delegating parent session's cwd. */
    cwd?: string;
    /** Extra arguments passed to every pi invocation (e.g. `['--no-context-files']`). */
    args?: string[];
    /** Maximum wall-clock time for one run in ms (default 600000 = 10 minutes). */
    timeoutMs?: number;
}
export declare const Config: z<Config>;
export declare function apply(ctx: Context, config: Config): void;
