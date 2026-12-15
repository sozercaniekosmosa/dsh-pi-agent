/**
 * Windows-friendly spawning of the `pi` CLI.
 *
 * On Windows `pi` is installed as a `.cmd` shim (`pi.cmd`). Node's `spawn`
 * cannot execute a `.cmd` without a shell: `spawn('pi')` fails with ENOENT
 * (CreateProcess only appends `.exe`) and `spawn('pi.cmd')` throws EINVAL.
 *
 * Running the shim through `cmd.exe /d /s /c` with one verbatim command line
 * is the portable way to launch it. A bare command name (`pi`) is left
 * unquoted because cmd only applies PATHEXT lookup to an unquoted token; a
 * path with spaces/separators is quoted.
 */
export interface PiSpawnSpec {
    command: string;
    args: string[];
    shell: boolean;
    windowsVerbatimArguments?: boolean;
}
export declare function piSpawnSpec(piPath: string, args: string[]): PiSpawnSpec;
