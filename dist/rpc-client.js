/**
 * PiRpcClient — spawns a headless `pi --mode rpc` process and speaks the
 * JSONL protocol on stdin/stdout.
 *
 * Commands are JSON objects on stdin; responses and agent events are JSON
 * lines on stdout. Responses carry the caller's `id` for correlation; events
 * are streamed as they occur (see `AgentSessionEvent` in
 * `@earendil-works/pi-coding-agent`).
 */
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { piSpawnSpec } from "./spawn-pi.js";
import { excludeToolsArgs } from "./tool-list.js";
/**
 * Build the argument vector for one `pi --mode rpc` child. Exported so tests
 * can check both the resume and the ephemeral branch without spawning Pi.
 */
export function buildPiRpcArgs(options) {
    // A session file carries the pre-handoff history; without one the child
    // runs ephemeral (current default behavior).
    // RPC has no interactive trust prompt; approve the project so Pi loads
    // its project-local skills (`.agents/skills`, `.pi/skills`) in headless mode.
    const args = options.sessionFile !== undefined
        ? ['--mode', 'rpc', '--approve', '--session', options.sessionFile]
        : ['--mode', 'rpc', '--approve', '--no-session'];
    return [...args, ...excludeToolsArgs(options.excludeTools)];
}
export class PiRpcClient {
    cwd;
    proc;
    events = new EventEmitter();
    pending = new Map();
    buffer = '';
    closed = false;
    nextId = 0;
    logger;
    constructor(options) {
        this.cwd = resolve(options.cwd);
        this.logger = options.logger;
        const piPath = options.piPath ?? 'pi';
        const args = buildPiRpcArgs({ sessionFile: options.sessionFile, excludeTools: options.excludeTools });
        const spec = piSpawnSpec(piPath, args);
        this.proc = spawn(spec.command, spec.args, {
            cwd: this.cwd,
            env: process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            shell: spec.shell,
            ...(spec.windowsVerbatimArguments === undefined ? {} : { windowsVerbatimArguments: spec.windowsVerbatimArguments }),
        });
        this.proc.stdout.setEncoding('utf8');
        this.proc.stdout.on('data', (chunk) => this.onData(chunk));
        this.proc.stderr.setEncoding('utf8');
        this.proc.stderr.on('data', (chunk) => this.logger?.(`[pi:stderr] ${chunk.trimEnd()}`));
        this.proc.on('error', (error) => this.logger?.(`[pi:error] ${String(error)}`));
        this.proc.on('exit', (code, signal) => {
            this.closed = true;
            this.logger?.(`[pi:exit] code=${String(code)} signal=${String(signal)}`);
            const failure = new Error(`pi process exited (code=${String(code)} signal=${String(signal)})`);
            for (const entry of this.pending.values())
                entry.reject(failure);
            this.pending.clear();
            this.events.emit('exit', { code, signal });
        });
        if (options.signal) {
            options.signal.addEventListener('abort', () => {
                if (!this.closed)
                    this.proc.kill('SIGTERM');
            }, { once: true });
        }
        if (options.model) {
            void this.send({ type: 'set_model', provider: options.model.split('/')[0], modelId: options.model.split('/').slice(1).join('/') })
                // Teardown can kill the child before this command's response arrives;
                // without a handler the rejection becomes an unhandled rejection that
                // crashes the host process.
                .catch(() => undefined);
        }
    }
    onData(chunk) {
        this.buffer += chunk;
        let index;
        while ((index = this.buffer.indexOf('\n')) !== -1) {
            const line = this.buffer.slice(0, index);
            this.buffer = this.buffer.slice(index + 1);
            if (line.trim() === '')
                continue;
            let message;
            try {
                message = JSON.parse(line);
            }
            catch {
                this.logger?.(`[pi:bad-json] ${line.slice(0, 200)}`);
                continue;
            }
            this.dispatch(message);
        }
    }
    dispatch(message) {
        if (!message || typeof message !== 'object')
            return;
        const record = message;
        if (record.type === 'response') {
            const response = message;
            const id = response.id ?? response.command;
            if (id === undefined)
                return;
            const entry = this.pending.get(id);
            if (!entry)
                return;
            this.pending.delete(id);
            entry.resolve(response);
            return;
        }
        this.logger?.(`[pi:event] ${String(record.type)}`);
        this.events.emit('event', message);
    }
    /**
     * Send one command and await its correlated response.
     * @returns the response envelope (success or failure).
     */
    send(command) {
        if (this.closed)
            return Promise.reject(new Error('pi process is not running'));
        const id = command.id ?? `cmd-${++this.nextId}`;
        const framed = { ...command, id };
        return new Promise((resolvePromise, reject) => {
            this.pending.set(id, { resolve: resolvePromise, reject });
            const line = JSON.stringify(framed);
            this.logger?.(`[pi:cmd] ${line.slice(0, 200)}`);
            this.proc.stdin.write(`${line}\n`, (error) => {
                if (error) {
                    this.pending.delete(id);
                    reject(error);
                }
            });
        });
    }
    /** Send a prompt, optionally with images, and await the terminal `response` (run completion signal). */
    async prompt(message, images) {
        const response = await this.send({
            type: 'prompt',
            message,
            ...(images === undefined || images.length === 0 ? {} : { images }),
        });
        if (!response.success)
            throw new Error(`pi prompt failed: ${response.error ?? 'unknown error'}`);
    }
    /** Abort the active run. */
    async abort() {
        try {
            await this.send({ type: 'abort' });
        }
        catch {
            // process may already be gone
        }
    }
    /** Subscribe to agent events. Returns an unsubscribe function. */
    onEvent(listener) {
        this.events.on('event', listener);
        return () => this.events.off('event', listener);
    }
    /** Resolves when the child process exits. */
    onExit(listener) {
        this.events.on('exit', listener);
        return () => this.events.off('exit', listener);
    }
    get running() {
        return !this.closed;
    }
    close() {
        if (this.closed)
            return;
        this.closed = true;
        try {
            this.proc.kill('SIGTERM');
        }
        catch {
            // already gone
        }
    }
}
