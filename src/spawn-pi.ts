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
  command: string
  args: string[]
  shell: boolean
  windowsVerbatimArguments?: boolean
}

/** Quote one argument for cmd.exe / the Windows C runtime. */
function quoteForCmd(value: string): string {
  // Escape embedded quotes and trailing backslashes per the Windows argv rules,
  // then wrap the argument in quotes so spaces and cmd metacharacters stay one token.
  const escaped = value
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, '$1$1')
  return `"${escaped}"`
}

/** Quote a command token only when it is not a bare executable name. */
function quoteCommandToken(value: string): string {
  return /^[A-Za-z0-9_.-]+$/.test(value) ? value : quoteForCmd(value)
}

export function piSpawnSpec(piPath: string, args: string[]): PiSpawnSpec {
  const isWindows = process.platform === 'win32'
  const isNativeExe = /\.exe$/i.test(piPath)
  if (!isWindows || isNativeExe) return { command: piPath, args, shell: false }

  // `.cmd`/`.bat` shims and bare names resolved through PATH (which can only
  // ever pick up `pi.cmd` on Windows) both need cmd.exe. Wrap the complete
  // inner command in one extra pair of quotes: `cmd /s /c` strips the first and
  // last quote, leaving the individual quoted tokens intact.
  const inner = [quoteCommandToken(piPath), ...args.map(quoteForCmd)].join(' ')
  const commandLine = `"${inner}"`
  return {
    command: process.env.ComSpec ?? 'cmd.exe',
    args: ['/d', '/s', '/c', commandLine],
    shell: false,
    windowsVerbatimArguments: true,
  }
}
