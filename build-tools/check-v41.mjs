// node build-tools/check-v41.mjs DESK-NNN --out a/new/attempt-directory
// node build-tools/check-v41.mjs --materialize a/new/directory
//
// Runs a v4.1 card's case against yuki-core's K16 tools, pinned in ci/v4/core-tools.lock.json. Each
// locked file is read from yuki-core's git objects at the locked commit, never its working tree, or
// from YUKI_V4_CORE_TOOLS, a directory --materialize wrote for a snapshot without a yuki-core
// checkout. Every file is checked against its locked SHA-256 before anything runs. Builds go through
// the existing npm scripts inside the case's K16 stage; a governance case builds nothing.
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LOCK = 'ci/v4/core-tools.lock.json'
const CARDS = { 'DESK-001': { case: 'build-tools/v41/DESK-001.py' } }

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { maxBuffer: 1 << 28 })

// The folder holding the three repositories: the parent of this repository's main checkout, also
// from a linked worktree. A snapshot without git falls back to the folder holding this one.
function workspace() {
  try {
    const common = git(ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    return dirname(dirname(common.toString().trim()))
  } catch {
    return dirname(ROOT)
  }
}

// Evidence is committed to a public repository: it names {workspace} and {home}, never this host.
function portable(text) {
  const places = [
    [workspace(), '{workspace}'],
    [homedir(), '{home}'],
  ].sort((a, b) => b[0].length - a[0].length)
  for (const [real, mark] of places) text = text.split(real).join(mark)
  return text
}

// The locked files, each read from its source and checked against its locked digest.
function coreTools() {
  const lock = JSON.parse(readFileSync(join(ROOT, LOCK), 'utf8'))
  const snapshot = process.env.YUKI_V4_CORE_TOOLS
  const core = process.env.YUKI_CORE_ROOT || join(workspace(), 'yuki-core')
  const files = {}
  for (const [path, digest] of Object.entries(lock.files)) {
    let data
    try {
      data = snapshot ? readFileSync(join(snapshot, path)) : git(core, 'show', `${lock.commit}:${path}`)
    } catch (error) {
      throw Error(`cannot read ${path} at ${lock.commit}: ${error.message.split('\n')[0]}`)
    }
    if (sha256(data) !== digest)
      throw Error(`${path} has SHA-256 ${sha256(data)}; ${LOCK} pins ${digest}`)
    files[path] = data
  }
  return { lock, files, source: snapshot ? 'snapshot' : 'git' }
}

function materialize(tools, directory) {
  for (const [path, data] of Object.entries(tools.files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), data)
  }
}

// The checkout's commit and whether it differs from it, the attempt directory left out when the card
// writes it inside the checkout, as the taskbook's artifacts/<card>/<attempt> does.
function source(out) {
  const inside = relative(ROOT, out)
  const own =
    inside && !inside.startsWith('..') && !isAbsolute(inside)
      ? [`:(exclude)${inside.split('\\').join('/')}`]
      : []
  try {
    return {
      commit: git(ROOT, 'rev-parse', 'HEAD').toString().trim(),
      dirty: git(ROOT, 'status', '--porcelain=v1', '--', '.', ...own).toString() !== '',
    }
  } catch {
    return null
  }
}

function filesBelow(directory) {
  return readdirSync(directory, { recursive: true })
    .map((name) => join(directory, name))
    .filter((path) => statSync(path).isFile() && !/(^|[\\/])\._/.test(relative(directory, path)))
}

function runCard(card, out) {
  const spec = CARDS[card]
  const python = process.env.YUKI_V4_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const started = Date.now()
  const manifest = {
    format_version: 1,
    card,
    status: 'failed',
    exit_code: 1,
    command: ['node', 'build-tools/check-v41.mjs', card, '--out', portable(out)],
    case: spec.case,
    source: source(out),
    tools: { node: process.version, platform: `${process.platform}-${process.arch}` },
    core_tools: null,
    failure: null,
    assertions: { total: 0, passed: 0, failed: 0 },
    artifacts: {},
  }
  const copy = mkdtempSync(join(tmpdir(), 'yuki-v41-core-'))
  try {
    const tools = coreTools()
    manifest.core_tools = {
      lock: LOCK,
      lock_sha256: sha256(readFileSync(join(ROOT, LOCK))),
      repo: tools.lock.repo,
      commit: tools.lock.commit,
      source: tools.source,
      files: tools.lock.files,
    }
    materialize(tools, copy)
    const run = spawnSync(
      python,
      ['-B', spec.case, '--core', copy, '--workspace', workspace(), '--out', out],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          YUKI_V4_NODE: process.execPath,
          YUKI_V4_POLICY_PATH: join(copy, 'ci/v4/budget-policy.json'),
          YUKI_V4_ROOTS_PATH: join(copy, 'ci/v4/roots.json'),
        },
        maxBuffer: 1 << 28,
      },
    )
    writeFileSync(join(out, 'stdout.txt'), run.stdout ?? '')
    writeFileSync(join(out, 'stderr.txt'), run.stderr ?? '')
    if (run.error) throw run.error
    manifest.tools.python = spawnSync(python, ['--version']).stdout.toString().trim()
    const result = JSON.parse(readFileSync(join(out, 'case-result.json'), 'utf8'))
    const assertions = result.assertions
    writeFileSync(join(out, 'assertions.json'), JSON.stringify(assertions, null, 2) + '\n')
    writeFileSync(
      join(out, 'v4-delta-assertions.json'),
      JSON.stringify(
        assertions.filter((item) => item.group === 'K00'),
        null,
        2,
      ) + '\n',
    )
    const failed = assertions.filter((item) => !item.passed).length
    manifest.assertions = { total: assertions.length, passed: assertions.length - failed, failed }
    if (result.failure || run.status) throw Error(result.failure || `case exited ${run.status}`)
    if (!assertions.length) throw Error('empty case')
    if (JSON.stringify(source(out)) !== JSON.stringify(manifest.source))
      throw Error('source changed during the run')
    manifest.status = 'verified'
    manifest.exit_code = 0
  } catch (error) {
    manifest.failure = portable(error.message)
  } finally {
    rmSync(copy, { recursive: true, force: true })
    manifest.duration_seconds = (Date.now() - started) / 1000
    for (const path of filesBelow(out).sort())
      manifest.artifacts[relative(out, path).split('\\').join('/')] = sha256(readFileSync(path))
    writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  }
  console.log(JSON.stringify({ card, status: manifest.status, out, failure: manifest.failure }))
  return manifest.exit_code
}

const args = process.argv.slice(2)
const materializing = args.length === 2 && args[0] === '--materialize'
if (!materializing && !(args.length === 3 && args[1] === '--out' && CARDS[args[0]])) {
  console.error('usage: node build-tools/check-v41.mjs CARD --out DIR | --materialize DIR')
  console.error('cards: ' + Object.keys(CARDS).join(', '))
  process.exit(2)
}
const out = resolve(args.at(-1))
if (existsSync(out)) {
  console.error('output exists; choose a new attempt directory')
  process.exit(2)
}
if (materializing) {
  let tools
  try {
    tools = coreTools()
  } catch (error) {
    console.error(portable(error.message))
    process.exit(1)
  }
  materialize(tools, out)
} else {
  mkdirSync(out, { recursive: true })
  process.exit(runCard(args[0], out))
}
