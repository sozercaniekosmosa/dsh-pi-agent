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
export declare function normalizeExcludeTools(value: unknown): string[];
/**
 * Build the two argv tokens for `pi`, or `[]` when nothing is excluded so the
 * child's command line stays byte-for-byte identical to the old behavior.
 */
export declare function excludeToolsArgs(value: unknown): string[];
export interface RawExcludeScan {
    /** The raw arguments without `--exclude-tools` / `-xt` pairs. */
    args: string[];
    /** Values those raw flags carried (each still comma-separated as given). */
    values: string[];
    /** A raw exclude flag was the last token, with no value; Pi would fail. */
    dangling: boolean;
    /** Index of the raw `--` option terminator in `args`, or -1 when absent. */
    terminator: number;
}
/**
 * Pull raw `--exclude-tools` / `-xt` pairs out of `args` (Pi's raw escape
 * hatch in the subagent config). Everything else stays in place: other
 * options' values, positionals and anything after `--` are not touched.
 * A trailing flag without a value sets `dangling` instead of being dropped
 * silently.
 */
export declare function extractRawExcludeTools(raw: readonly string[] | undefined): RawExcludeScan;
