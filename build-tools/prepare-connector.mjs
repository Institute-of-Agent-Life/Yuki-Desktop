import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import pin from '../contracts/connector.json' with { type: 'json' }
import { extensionReceipt, materializeExtension } from './connector-extension.mjs'
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
const { values } = parseArgs({
  options: {
    backend: { type: 'string' },
    extensions: { type: 'string' },
    output: { type: 'string', default: '.cache/connector-runtime' },
  },
})
if (!!values.backend === !!values.extensions)
  throw Error('Select one checkout with --backend or --extensions')
const output = resolve(values.output)
const temporary = values.extensions ? mkdtempSync(join(tmpdir(), 'connector-build-')) : undefined
try {
  const source = temporary
    ? materializeExtension(resolve(values.extensions), temporary)
    : resolve(values.backend, 'packages/yuki-agent-connector')
  execFileSync(
    'uv',
    [
      'run',
      '--frozen',
      '--project',
      source,
      'python',
      join(source, 'scripts/build_runtime.py'),
      '--output',
      output,
      '--cache',
      resolve('.cache/connector-downloads'),
    ],
    { stdio: 'inherit', shell: false, windowsHide: true },
  )
  const manifest = readFileSync(join(output, 'manifest.json'))
  const commit = temporary
    ? pin.commit
    : execFileSync('git', ['-C', resolve(values.backend), 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim()
  writeFileSync(
    output + '.source.json',
    JSON.stringify({
      commit,
      version: JSON.parse(manifest).version,
      ...(temporary ? { extensions: extensionReceipt(manifest) } : {}),
    }) + '\n',
  )
} finally {
  if (temporary) rmSync(temporary, { recursive: true, force: true })
}
