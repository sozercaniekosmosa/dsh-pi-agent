/**
 * Helpers for Pi's `--exclude-tools` denylist.
 *
 * Pi accepts tool names or glob patterns (`mcp__*`) as one comma-separated
 * CLI value. The plugin exposes the same list as a typed config array and
 * normalises it here so both the RPC child and the `pi -p` subagent pass the
 * exact same tokens.
 */

/**
 * Flatten a config value into the names Pi should exclude.
 *
 * Accepts an array of strings; commas inside an entry are treated as
 * separators too (so `['read,write']` and `['read', 'write']` are equivalent).
 * Entries are trimmed, empty/non-string entries are dropped and duplicates
 * collapse while order is preserved. Whether a name or pattern matches an
 * actual tool is decided by Pi, not here.
 */
export function normalizeExcludeTools(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const names = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    for (const part of entry.split(',')) {
      const name = part.trim()
      if (name !== '') names.add(name)
    }
  }
  return [...names]
}

/**
 * Build the two argv tokens for `pi`, or `[]` when nothing is excluded so the
 * child's command line stays byte-for-byte identical to the old behavior.
 */
export function excludeToolsArgs(value: unknown): string[] {
  const names = normalizeExcludeTools(value)
  return names.length === 0 ? [] : ['--exclude-tools', names.join(',')]
}

/**
 * Pi options that consume the following argv token as their value. Mirrors
 * the value-taking part of Pi's CLI grammar (see `pi --help`) so a value that
 * happens to look like another flag — e.g. `--append-system-prompt
 * '--exclude-tools read'` — is not mistaken for a real exclude flag.
 */
const PI_VALUE_OPTIONS = new Set([
  '--provider',
  '--model',
  '--api-key',
  '--system-prompt',
  '--append-system-prompt',
  '--mode',
  '--session',
  '--session-id',
  '--fork',
  '--session-dir',
  '--agent-dir',
  '--name',
  '-n',
  '--models',
  '--tools',
  '-t',
  '--thinking',
  '--extension',
  '-e',
  '--skill',
  '--prompt-template',
  '--theme',
  '--use-theme',
  '--export',
  '--tui-mode',
])

export interface RawExcludeScan {
  /** The raw arguments without `--exclude-tools` / `-xt` pairs. */
  args: string[]
  /** Values those raw flags carried (each still comma-separated as given). */
  values: string[]
  /** A raw exclude flag was the last token, with no value; Pi would fail. */
  dangling: boolean
  /** Index of the raw `--` option terminator in `args`, or -1 when absent. */
  terminator: number
}

/**
 * Pull raw `--exclude-tools` / `-xt` pairs out of `args` (Pi's raw escape
 * hatch in the subagent config). Everything else stays in place: other
 * options' values, positionals and anything after `--` are not touched.
 * A trailing flag without a value sets `dangling` instead of being dropped
 * silently.
 */
export function extractRawExcludeTools(raw: readonly string[] | undefined): RawExcludeScan {
  const input = raw ?? []
  const args: string[] = []
  const values: string[] = []
  let dangling = false
  let terminator = -1
  for (let index = 0; index < input.length; index += 1) {
    const token = input[index]!
    if (token === '--') {
      // Everything after the terminator is messaging, never an option.
      terminator = args.length
      args.push(...input.slice(index))
      break
    }
    if (token === '--exclude-tools' || token === '-xt') {
      if (index + 1 >= input.length) {
        dangling = true
        continue
      }
      index += 1
      values.push(input[index]!)
      continue
    }
    args.push(token)
    if (PI_VALUE_OPTIONS.has(token) && index + 1 < input.length) {
      index += 1
      args.push(input[index]!)
    }
  }
  return { args, values, dangling, terminator }
}
