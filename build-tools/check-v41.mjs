// node build-tools/check-v41.mjs DESK-NNN --out a/new/attempt-directory
// node build-tools/check-v41.mjs --materialize a/new/directory
//
// Runs a v4.1 card's case on Python 3.12 or later: YUKI_V4_PYTHON when set, else python3.12 (python on
// Windows). The case loads yuki-core's K16 tools through build-tools/v41/core_tools.py, which checks
// every file ci/v4/core-tools.lock.json pins before any of it runs. --materialize writes those checked
// files for a snapshot without a yuki-core checkout, whose run names them in YUKI_CORE_TOOLS_DIR.
// Python runs isolated (-I), without PYTHONPATH, PYTHONHOME or git's repository variables.
//
// The source is a snapshot whose .yuki-source.json states every file's SHA-256 as yuki-core's
// ci/source.py writes it, that record winning over a .git beside it as there; else this git checkout.
// A snapshot file that differs refuses the run, and a snapshot counts only with the SHA-256 of the ZIP
// it came from in YUKI_SOURCE_SNAPSHOT_SHA256. Without one, or with neither a record nor git, the
// source is unverified and the run fails. Only regular files are listed as artifacts, never a link.
// Builds go through the existing npm scripts inside the case's K16 stage; a governance case builds
// nothing.
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LOADER = 'build-tools/v41/core_tools.py'
const MARKER = '.yuki-source.json'
const CARDS = {
  'DESK-001': { case: 'build-tools/v41/DESK-001.py' },
  'DESK-002': { case: 'build-tools/v41/DESK-002.py' },
  'DESK-003': { case: 'build-tools/v41/DESK-003.py' },
  'DESK-004': { case: 'build-tools/v41/DESK-004.py' },
}
// Variables that would point git or Python at something other than what this run names.
const DROPPED = new Set([
  'PYTHONPATH',
  'PYTHONHOME',
  'GIT_DIR',
  'GIT_INDEX_FILE',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
])
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !DROPPED.has(name.toUpperCase())))

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const git = (cwd, ...args) =>
  execFileSync('git', ['--no-optional-locks', '-C', cwd, ...args], { env: ENV, maxBuffer: 1 << 28 })
    .toString()
    .trim()

// The folder holding the three repositories: the parent of this repository's main checkout, also
// from a linked worktree. A snapshot without git falls back to the folder holding this one.
function workspace() {
  try {
    return dirname(dirname(git(ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir')))
  } catch {
    return dirname(ROOT)
  }
}

// Evidence is committed to a public repository: it names {checkout}, {workspace} and {home},
// never this host, and {lease} for the slot's lease token a runner hands the card. hjw's runner
// unpacks the snapshot at runs/<token>, so the checkout's own path names the token too. Each place
// is replaced as it is written and as a JSON string holds it, a Windows path's backslashes doubled,
// the longest first, in every file the wrapper writes; the case masks its own files as it writes them.
function portable(text) {
  const token = process.env.YUKI_V4_LEASE
  const places = [
    [ROOT, '{checkout}'],
    [workspace(), '{workspace}'],
    [homedir(), '{home}'],
    [token, '{lease}'],
  ]
    .filter(([real]) => real)
    .flatMap(([real, mark]) => [
      [real, mark],
      [JSON.stringify(real).slice(1, -1), mark],
    ])
    .sort((a, b) => b[0].length - a[0].length)
  for (const [real, mark] of places) text = text.split(real).join(mark)
  return text
}

// value with every string in it portable(), as JSON holds it.
const masked = (value) =>
  JSON.parse(JSON.stringify(value), (key, item) =>
    typeof item === 'string' ? portable(item) : item,
  )

// Python's json.dumps(value, sort_keys=True) of a {name: digest} map, byte for byte: ci/source.py
// hashes that text for tree_sha256.
function pythonJson(files) {
  const short = { '"': '\\"', '\\': '\\\\', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' }
  const quote = (text) =>
    '"' +
    text.replace(
      /[^ -~]|["\\]/gu,
      (char) =>
        short[char] ??
        [...Array(char.length).keys()].map((i) => '\\u' + char.charCodeAt(i).toString(16).padStart(4, '0')).join(''),
    ) +
    '"'
  const byCodePoint = (a, b) => {
    const [x, y] = [[...a], [...b]]
    for (let i = 0; i < Math.min(x.length, y.length); i++)
      if (x[i] !== y[i]) return x[i].codePointAt(0) - y[i].codePointAt(0)
    return x.length - y.length
  }
  const keys = Object.keys(files).sort(byCodePoint)
  return '{' + keys.map((key) => `${quote(key)}: ${quote(files[key])}`).join(', ') + '}'
}

// A snapshot's source record, each listed file and the tree digest checked as ci/source.py checks them;
// unverified without the 64-hex SHA-256 of the ZIP the snapshot came from.
function snapshot() {
  const record = JSON.parse(readFileSync(join(ROOT, MARKER), 'utf8'))
  const top = realpathSync(ROOT)
  for (const [name, digest] of Object.entries(record.files)) {
    const path = join(ROOT, name)
    const real = realpathSync(path)
    if (real !== top && !real.startsWith(top + sep)) throw Error(`snapshot file ${name} lies outside the snapshot`)
    if (sha256(readFileSync(path)) !== digest) throw Error(`snapshot file ${name} does not match ${MARKER}`)
  }
  if (sha256(pythonJson(record.files)) !== record.tree_sha256)
    throw Error(`the file list in ${MARKER} does not match its tree_sha256`)
  const zip = process.env.YUKI_SOURCE_SNAPSHOT_SHA256
  if (!/^[0-9a-f]{64}$/.test(zip ?? ''))
    return {
      kind: 'unverified',
      why: 'a snapshot without the 64-hex SHA-256 of its ZIP in YUKI_SOURCE_SNAPSHOT_SHA256',
    }
  return {
    kind: 'snapshot',
    commit: record.commit,
    branch: record.branch,
    dirty: record.dirty,
    tree_sha256: record.tree_sha256,
    files: Object.keys(record.files).length,
    snapshot_sha256: zip,
  }
}

// Where this run's source came from: a verified snapshot when a source record is here, as in
// ci/source.py; else the checkout's commit and whether it differs from it, the attempt directory left
// out when the card writes it inside the checkout. Throws when a snapshot does not match its record.
function source(out) {
  if (existsSync(join(ROOT, MARKER))) return snapshot()
  if (existsSync(join(ROOT, '.git'))) {
    const inside = relative(ROOT, out)
    const own =
      inside && !inside.startsWith('..') && !isAbsolute(inside) ? [`:(exclude)${inside.split('\\').join('/')}`] : []
    try {
      const commit = git(ROOT, 'rev-parse', '--verify', 'HEAD')
      const status = git(ROOT, 'status', '--porcelain=v1', '--untracked-files=normal', '--', '.', ...own)
      return { kind: 'git', commit, dirty: status !== '' }
    } catch (error) {
      return { kind: 'unverified', why: 'git could not read the checkout: ' + error.message.split('\n')[0] }
    }
  }
  return { kind: 'unverified', why: `no git checkout and no ${MARKER}` }
}

// The Python to run and its version, refused below 3.12.
function python() {
  const path = process.env.YUKI_V4_PYTHON || (process.platform === 'win32' ? 'python' : 'python3.12')
  const probe = spawnSync(path, ['-I', '-c', 'import sys; print(sys.version.split()[0])'], { env: ENV })
  const version = probe.status === 0 ? probe.stdout.toString().trim() : null
  const [major, minor] = (version || '').split('.').map(Number)
  if (!(major > 3 || (major === 3 && minor >= 12)))
    throw Error(`Python 3.12 or later is required; ${path} is ${version || 'not runnable'}`)
  return { path, version }
}

// [name, path] of each regular file below directory, its name the path below it joined by '/': each
// folder is listed here and entered only when it is a folder itself, never through a link, so every
// artifact listed is one the runner packs, and a POSIX name holding a backslash stays as it is.
// AppleDouble files (._*) are left out.
function filesBelow(directory, prefix = '') {
  const found = []
  for (const name of readdirSync(directory).sort()) {
    if (name.startsWith('._')) continue
    const path = join(directory, name)
    const info = lstatSync(path)
    if (info.isDirectory()) found.push(...filesBelow(path, prefix + name + '/'))
    else if (info.isFile()) found.push([prefix + name, path])
  }
  return found
}

function runCard(card, out) {
  const spec = CARDS[card]
  const started = Date.now()
  const manifest = {
    format_version: 2,
    card,
    status: 'failed',
    exit_code: 1,
    command: ['node', 'build-tools/check-v41.mjs', card, '--out', portable(out)],
    case: spec.case,
    source: null,
    tools: { node: process.version, platform: `${process.platform}-${process.arch}`, python: null },
    core_tools: null,
    failure: null,
    assertions: { total: 0, passed: 0, failed: 0 },
    artifacts: {},
  }
  try {
    manifest.source = source(out)
    if (manifest.source.kind === 'unverified') throw Error('the source is unverified: ' + manifest.source.why)
    const py = python()
    manifest.tools.python = py.version
    const run = spawnSync(py.path, ['-I', '-X', 'utf8', '-B', spec.case, '--workspace', workspace(), '--out', out], {
      cwd: ROOT,
      env: { ...ENV, YUKI_V4_NODE: process.execPath },
      maxBuffer: 1 << 28,
    })
    writeFileSync(join(out, 'stdout.txt'), portable((run.stdout ?? '').toString('utf8')))
    writeFileSync(join(out, 'stderr.txt'), portable((run.stderr ?? '').toString('utf8')))
    if (run.error) throw run.error
    const result = JSON.parse(readFileSync(join(out, 'case-result.json'), 'utf8'))
    manifest.core_tools = masked(result.core_tools)
    const assertions = masked(result.assertions)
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
    const after = source(out)
    if (after.kind === 'unverified' || JSON.stringify(after) !== JSON.stringify(manifest.source))
      throw Error('the source changed during the run, or could not be read again')
    manifest.status = 'verified'
    manifest.exit_code = 0
  } catch (error) {
    manifest.failure = portable(error.message)
  } finally {
    manifest.duration_seconds = (Date.now() - started) / 1000
    // No file but the wrapper's own is rewritten: a build output kept in out stays as the build wrote it,
    // and a SHA-256 the case printed of its file stays that file's. A name that portable() changes would
    // name this host or the token in the manifest, so it is listed under none and fails the run.
    const named = []
    for (const [name, path] of filesBelow(out)) {
      if (portable(name) === name) manifest.artifacts[name] = sha256(readFileSync(path))
      else named.push(portable(name))
    }
    if (named.length) {
      const why = 'a file of the attempt is named by this host or the lease token: ' + named.join(', ')
      Object.assign(manifest, { status: 'failed', exit_code: 1 })
      manifest.failure = manifest.failure ? `${manifest.failure}; ${why}` : why
    }
    writeFileSync(join(out, 'manifest.json'), portable(JSON.stringify(manifest, null, 2)) + '\n')
  }
  const line = { card, status: manifest.status, out: portable(out), failure: manifest.failure }
  console.log(JSON.stringify(line))
  return manifest.exit_code
}

function materialize(out) {
  let py
  try {
    py = python()
  } catch (error) {
    console.error(error.message)
    return 1
  }
  const run = spawnSync(py.path, ['-I', '-B', LOADER, 'materialize', '--out', out, '--workspace', workspace()], {
    cwd: ROOT,
    env: ENV,
    stdio: 'inherit',
  })
  return run.status ?? 1
}

const args = process.argv.slice(2)
const materializing = args.length === 2 && args[0] === '--materialize'
if (!materializing && !(args.length === 3 && args[1] === '--out' && Object.hasOwn(CARDS, args[0]))) {
  console.error('usage: node build-tools/check-v41.mjs CARD --out DIR | --materialize DIR')
  console.error('cards: ' + Object.keys(CARDS).join(', '))
  process.exit(2)
}
const out = resolve(args.at(-1))
if (materializing) process.exit(materialize(out))
// The attempt directory is claimed by one mkdir of its last level: of runs racing for it, one wins.
mkdirSync(dirname(out), { recursive: true })
try {
  mkdirSync(out)
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  console.error('output exists; choose a new attempt directory')
  process.exit(2)
}
process.exit(runCard(args[0], out))
