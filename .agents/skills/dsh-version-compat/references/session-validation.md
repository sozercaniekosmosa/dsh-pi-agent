# Validating a DSH v4 session log

Use the `dsh-session-format` / `dsh-session-format-v3-to-v4` packages from the
**target DSH runtime**, not from an arbitrary old checkout.

## Extracting a compressed session log

DSH stores sessions as concatenated zstd frames. If a plain JSONL export is
needed for inspection:

```js
import fs from 'node:fs'
import z from 'node:zlib'

const bytes = fs.readFileSync(rawPath)
const starts = []
for (let i = 0; i < bytes.length - 4; i += 1) {
  if (bytes[i] === 0x28 && bytes[i + 1] === 0xb5 &&
      bytes[i + 2] === 0x2f && bytes[i + 3] === 0xfd) starts.push(i)
}
let text = ''
for (let k = 0; k < starts.length; k += 1) {
  const end = k + 1 < starts.length ? starts[k + 1] : bytes.length
  text += z.zstdDecompressSync(bytes.subarray(starts[k], end)).toString()
}
const [header, ...rows] = text.trim().split('\n').map((line) => JSON.parse(line))
```

## Validating rows with the v4 codec

Run with `cwd` set to the directory containing the target DSH node_modules (or
resolve the absolute package paths explicitly):

```js
import fs from 'node:fs'
import {
  releasedV4SessionFormatCodec,
  assertReleasedV4Relationships,
} from './node_modules/@deepseek-ai/dsh-session-format-v3-to-v4/lib/index.js'
import {
  SessionFormatEventCollector,
} from './node_modules/@deepseek-ai/dsh-session-format/lib/index.js'

const lines = fs.readFileSync(jsonlPath, 'utf8').trim().split('\n')
const rows = lines.map((line) => JSON.parse(line))
const header = rows.shift()

const decoder = releasedV4SessionFormatCodec.createDecoder(header)
const collector = new SessionFormatEventCollector()
for (const row of rows) decoder.decodeRow(row, collector)
const inheritedEventCount = decoder.finish?.(collector) ?? 0

assertReleasedV4Relationships(
  { header: decoder.header, events: collector.values, inheritedEventCount },
  new Set([
    'turn/start', 'turn/end', 'step/start', 'step/end',
    'assistant/message', 'tool/call', 'tool/result',
    'user/message', 'system/message', 'developer/message',
    'request/header', 'request/context',
    'compaction/start', 'compaction/summary', 'compaction/end',
    'session/title', 'session/end-seed',
    'agent/inbox/spliced', 'agent-preset/selected',
    'permission/preset', 'sandbox/mode', 'approval/policy',
    'model/selection', 'job/registered', 'job/settled',
    'approval/asked', 'approval/decided', 'command/run',
    'command/done', 'workspace/changes',
  ]),
)
console.log('session log is valid')
```

Notes:

- `assertReleasedV4Relationships` is where errors such as
  `system/message requires a protected first surface head` and
  `turn/start does not open the expected turn` surface.
- The exact exported API can differ slightly between DSH versions. If an
  export is missing, inspect the target package's `lib/index.js` and
  `lib/types/index.d.ts` before adapting the script.
- Prefer wiring this check into `test/*.test.mjs` (using the target package
  path/devDependency) so `npm test` runs it automatically.
