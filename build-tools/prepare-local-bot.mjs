import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import server from '../contracts/ssh-server.json' with { type: 'json' }
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = (name) => args[args.indexOf(name) + 1]
if (!args.includes('--source'))
  throw new Error('Use --source with an explicitly checked-out compatible Yuki backend.')
const source = resolve(option('--source'))
const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: source,
  encoding: 'utf8',
}).trim()
const version = (await readFile(join(source, 'pyproject.toml'), 'utf8')).match(
  /^version\s*=\s*"([^"]+)"/m,
)?.[1]
if (!version) throw new Error('Backend project version missing')
const image = args.includes('--image')
  ? option('--image')
  : `ghcr.io/yuanyeyoutao/yuki:desktop-${revision}`
const output = join(root, 'resources/local-bot')
for (const name of [
  '.env.example',
  'docker-compose.yml',
  'docker-compose.local.yml',
  'config/SOUL.md',
]) {
  await mkdir(dirname(join(output, name)), { recursive: true })
  await copyFile(join(source, name), join(output, name))
}
// SSH uses published images. A development checkout may still report the previous release's version.
const files = await Promise.all(
  [
    ['install.sh', server.installerSha256],
    [`yuki-${server.version}-deploy.tar.gz`, server.bundleSha256],
  ].map(async ([name, digest]) => {
    const response = await globalThis.fetch(
      `https://github.com/YuanYeYouTao/Yuki/releases/download/v${server.version}/${name}`,
    )
    if (!response.ok) throw Error(`Cannot download ${name}: ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== digest)
      throw Error(`SSH release checksum mismatch: ${name}`)
    return { name, bytes }
  }),
)
await rm(join(output, 'server'), { recursive: true, force: true })
await mkdir(join(output, 'server'))
for (const { name, bytes } of files) await writeFile(join(output, 'server', name), bytes)
await writeFile(
  join(output, 'manifest.json'),
  JSON.stringify({ version, revision, image }, null, 2) + '\n',
)
console.log(`Prepared local Bot templates for ${revision} (${version})`)
