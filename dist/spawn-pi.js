/**
 * Windows-friendly spawning of the `pi` CLI.
 *
 * On Windows `pi` is installed as a `.cmd` shim (`pi.cmd`). Node's `spawn`
 * cannot execute a `.cmd` without a shell: `spawn('pi')` fails with ENOENT
 * (CreateProcess only appends `.exe`) and `spawn('pi.cmd')` throws EINVAL.
 * Building a single quoted command line and letting Node run it through
 * `cmd.exe` is the portable way to launch the shim.
 */
function quoteForCmd(value) {
    return `"${value.replace(/"/g, '""')}"`;
}
export function piSpawnSpec(piPath, args) {
    const isWindows = process.platform === 'win32';
    const isNativeExe = /\.exe$/i.test(piPath);
    if (!isWindows || isNativeExe)
        return { command: piPath, args, shell: false };
    // `.cmd`/`.bat` shims and bare names resolved through PATH (which can only
    // ever pick up `pi.cmd` on Windows) both need a shell.
    const commandLine = [quoteForCmd(piPath), ...args.map(quoteForCmd)].join(' ');
    return { command: commandLine, args: [], shell: true };
}
