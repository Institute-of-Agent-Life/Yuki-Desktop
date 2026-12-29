import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import pin from '../contracts/connector.json' with { type: 'json' }

const locks = {
  source: '154792af20993f9053d9bd3c6b5f1672173f398b95f9ba886d38208282bb744d',
  scripts: '4e35f4b79305a14770e7dd127e4719f7ac6ee59ea297fe7792ca8121bfc6afa7',
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const extensionReceipt = (manifest) => ({ ...locks, runtime: digest(manifest) })

/** Copy only reviewed files into the temporary build tree. The Python builder reads its
 * root licence two levels above the package and installs from this copy of uv.lock. */
export function materializeExtension(checkout, destination) {
  const unit = 'packages/yuki-agent-connector'
  const source = join(checkout, unit)
  const target = join(destination, unit)
  for (const [kind, expected] of Object.entries(locks)) {
    const raw = readFileSync(join(source, kind + '.lock.json'))
    if (digest(raw) !== expected) throw Error('Unreviewed Connector ' + kind + ' lock')
    const lock = JSON.parse(raw)
    if (lock.commit !== pin.commit || lock.repository !== pin.repository)
      throw Error('Connector origin differs from contracts/connector.json')
    for (const [path, hash] of Object.entries(lock.files)) {
      const bytes = readFileSync(join(source, path))
      if (digest(bytes) !== hash) throw Error('Changed Connector input ' + path)
      const file = join(target, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes)
      if (path === 'LICENSE') writeFileSync(join(destination, path), bytes)
    }
  }
  return target
}
