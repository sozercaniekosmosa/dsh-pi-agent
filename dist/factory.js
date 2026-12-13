/**
 * PiAgentFactory — the `AgentFactory` (`ctx.agents.setFactory`) that turns
 * DSH's frontend into a client for the Pi coding agent loop.
 *
 * When this plugin is loaded, every new session the frontend creates is
 * driven by a Pi child process (`pi --mode rpc`) instead of DSH's own
 * `dsh-agent-loop`. The factory mints the session, the scoped PiAgent, and
 * the Pi RPC child, then publishes both through the same ordered boundary the
 * default loop uses (`session/created`, `agent/created`,
 * `agent/session-start`), so DSH's frontend, hooks, and session log work
 * unchanged.
 *
 * To fall back to DSH's own loop, disable this plugin's entry (or the
 * profile patch inserting it) — the default `agent-loop` factory remains
 * registered underneath and becomes active again.
 */
import {} from '@deepseek-ai/dsh-agent';
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope';
import { SessionLogOffset, interruptedTurnClosers, } from '@deepseek-ai/dsh-session';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { buildPiSessionFile } from "./history.js";
import { PiAgent } from "./pi-agent.js";
import { PiRpcClient } from "./rpc-client.js";
export class PiAgentFactory {
    options;
    registryCtx;
    constructor(options, registryCtx) {
        this.options = options;
        this.registryCtx = registryCtx;
    }
    async createAgent(ownerCtx, options) {
        const id = options.sessionId;
        this.options.trace?.(`createAgent id=${String(id)} meta=${JSON.stringify(options.meta)}`);
        const cwd = options.meta?.cwd ?? this.options.cwd;
        const persistence = this.registryCtx.get('sessionPersistence');
        const session = this.registryCtx.sessions.prepare(id, {
            ...options.meta === undefined ? {} : { meta: options.meta },
            ...options.seed === undefined ? {} : { seed: options.seed },
        });
        let store;
        try {
            if (persistence !== undefined) {
                const write = await persistence.create(session.header, {
                    inheritedEventCount: session.inheritedEventCount,
                    ...options.signal === undefined ? {} : { signal: options.signal },
                });
                store = { handle: write, storedCount: 0 };
            }
            const handle = await this.assembleAndPublish(ownerCtx, 'startup', id, session, cwd, options.agentOptions, options.signal, options.setup, store);
            this.options.trace?.(`createAgent OK id=${String(id)}`);
            return handle;
        }
        catch (error) {
            await store?.handle.close().catch(() => undefined);
            this.options.trace?.(`createAgent FAILED id=${String(id)}: ${String(error)}`);
            throw error;
        }
    }
    async resume(ownerCtx, options) {
        const persistence = this.registryCtx.get('sessionPersistence');
        if (persistence === undefined) {
            throw new Error('cannot resume: session persistence is not configured (load a dsh-session-persistence backend)');
        }
        const id = options.resumeSessionId;
        this.options.trace?.(`resume id=${String(id)}`);
        let write;
        try {
            // `open(..., 'write')` claims single-writer ownership; the persistence
            // backend routes every later `session/event` of this session into it.
            write = await persistence.open(id, 'write', {
                ...options.signal === undefined ? {} : { signal: options.signal },
            });
            const cold = await write.read(0, undefined, {
                ...options.signal === undefined ? {} : { signal: options.signal },
            });
            // A log whose last turn never closed gets synthetic closers first, so the
            // rebuilt Session is a valid prefix and Pi sees no dangling call.
            const closers = interruptedTurnClosers(cold.events);
            if (closers.length > 0)
                await write.append(closers);
            const session = this.registryCtx.sessions.prepare(id, {
                seed: [...cold.events, ...closers],
                meta: structuredClone(write.header),
                inheritedEventCount: write.inheritedEventCount,
                eventState: cold.eventState,
            });
            const store = { handle: write, storedCount: cold.events.length + closers.length };
            const cwd = session.header.cwd ?? this.options.cwd;
            const handle = await this.assembleAndPublish(ownerCtx, 'resume', id, session, cwd, options.agentOptions, options.signal, options.setup, store);
            this.options.trace?.(`resume OK id=${String(id)}`);
            return handle;
        }
        catch (error) {
            await write?.close().catch(() => undefined);
            this.options.trace?.(`resume FAILED id=${String(id)}: ${String(error)}`);
            throw error;
        }
    }
    /**
     * Resolve a reader for durable image attachments from the host's attachment
     * service. The service (`@deepseek-ai/dsh-attachment`) is optional host
     * middleware, so it is looked up structurally instead of being declared as a
     * peer dependency: a profile without it simply keeps the ref-only history.
     * @returns the reader, or undefined when no attachment service is mounted.
     */
    attachmentReader() {
        const service = (() => {
            try {
                return this.registryCtx.get('attachments');
            }
            catch {
                return undefined;
            }
        })();
        if (service === undefined || service === null)
            return undefined;
        return async (ref) => {
            const stored = await service.readImage(ref);
            return { data: stored.data, mediaType: stored.ref?.mediaType };
        };
    }
    /** Mint the Pi RPC child, build the scoped PiAgent, and publish the pair. */
    async assembleAndPublish(ownerCtx, source, id, session, cwd, agentOptions, signal, setup, store) {
        ownerCtx.fiber.assertActive();
        if (signal?.aborted)
            throw new Error(`agent "${id}" creation aborted`);
        // The requested per-agent model route wins over the factory default. This
        // is what lets a delegated child (whose `agentOptions` come from
        // tool-subagent's config) run on a fixed model like `provider/model`
        // while the top-level session keeps the factory default.
        const requested = agentOptions;
        const model = requested?.model !== undefined && requested.model !== ''
            ? `${requested.provider ?? ''}/${requested.model}`.replace(/^\/+/, '')
            : this.options.model ?? '';
        const provider = model.split('/')[0] ?? '';
        const modelId = model.split('/').slice(1).join('/');
        const scope = createScope(this.registryCtx, id);
        // Rebuild the Pi session from DSH's durable log: the child inherits the
        // complete conversation (DSH-native turns and earlier Pi turns alike), so
        // a session handed off mid-stream continues with full context. Images are
        // durable attachment refs in that log, so the rebuild resolves them back to
        // bytes through the mounted attachment service when the profile has one.
        const attachments = this.attachmentReader();
        const sessionFile = await buildPiSessionFile({
            session,
            cwd,
            filePath: join(homedir(), '.dsh', 'pi-sessions', `${String(id).replace(/[^\w-]/g, '_')}.jsonl`),
            logger: this.options.logger,
            ...(attachments === undefined ? {} : { readImage: attachments }),
        });
        const rpc = new PiRpcClient({
            cwd,
            model: model === '' ? undefined : model,
            piPath: this.options.piPath,
            sessionFile,
            logger: this.options.logger,
        });
        const agent = new PiAgent({
            ctx: this.registryCtx,
            session,
            logger: this.options.logger,
            agentOptions: {
                ...agentOptions,
                // Only fill route fields the caller did not provide.
                ...(provider !== '' && requested?.provider === undefined ? { provider } : {}),
                ...(modelId !== '' && requested?.model === undefined ? { model: modelId } : {}),
            },
            rpc,
            cwd,
        });
        // Creation-window composition (the AgentFactory contract): await the
        // caller's setup on the agent's scoped context, invoke its synchronous
        // commit if any, and only then insert/announce — so no observer can see a
        // partially configured child world. Setup composes, it never drives. It
        // runs inside the try below so a rejection rolls the child back through
        // the same dispose path (agent, rpc child, scope).
        let detachSession;
        let detachAgent;
        let disposing;
        const dispose = () => (disposing ??= (async () => {
            try {
                agent.dispose();
                rpc.close();
                await store?.handle.close().catch(() => undefined);
            }
            finally {
                try {
                    detachAgent?.();
                    detachSession?.();
                }
                finally {
                    // PiAgent.dispose() already unwinds its own scope.
                }
            }
        })());
        const unfollowOwner = ownerCtx.effect(() => () => {
            if (disposing !== undefined)
                return;
            void dispose();
        });
        try {
            if (setup !== undefined) {
                try {
                    const setupCommit = await setup(agent.ctx, agent);
                    setupCommit?.commit();
                }
                catch (error) {
                    this.options.trace?.(`setup FAILED id=${String(id)}: ${String(error)}`);
                    throw error;
                }
            }
            // Events produced before publication never reach the backend's
            // `session/event` feed; hand them to the write handle first.
            if (store !== undefined) {
                const suffix = session.snapshotEvents(SessionLogOffset(store.storedCount));
                if (suffix.length > 0)
                    await store.handle.append(suffix);
            }
            detachSession = agent.ctx.sessions.enter(session);
            agent.ctx.sessions.announce(session);
            detachAgent = this.registryCtx.agents.enter(agent);
            await this.registryCtx.agents.announce(agent, source, signal);
            return { agent, dispose: () => dispose().then(() => undefined) };
        }
        catch (error) {
            unfollowOwner?.();
            await dispose();
            throw error;
        }
    }
}
