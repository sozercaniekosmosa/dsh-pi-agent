/**
 * Windows-friendly spawning of the `pi` CLI.
 *
 * On Windows `pi` is installed as a `.cmd` shim (`pi.cmd`). Node's `spawn`
 * cannot execute a `.cmd` without a shell: `spawn('pi')` fails with ENOENT
 * (CreateProcess only appends `.exe`) and `spawn('pi.cmd')` throws EINVAL.
 * Building a single quoted command line and letting Node run it through
 * `cmd.exe` is the portable way to launch the shim.
 */
export interface PiSpawnSpec {
    command: string;
    args: string[];
    shell: boolean;
}
export declare function piSpawnSpec(piPath: string, args: string[]): PiSpawnSpec;
