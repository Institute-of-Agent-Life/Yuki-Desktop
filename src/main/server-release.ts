import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lt, rcompare, valid } from 'semver'
import bundled from '../../contracts/ssh-server.json' with { type: 'json' }
import type { ServerBuild, ServerFiles, ServerRelease } from '../shared/server-updates'
import { ApiError } from './api/client'

const repository = 'YuanYeYouTao/Yuki'
const api = 'https://api.github.com/repos/' + repository
const versionNumber = /^\d+\.\d+\.\d+$/
type Release = {
  tag_name: string
  draft: boolean
  prerelease: boolean
  body: string
  assets: { name: string; digest: string }[]
}

export function assertUpgrade(source: ServerBuild, target: ServerRelease) {
  if (
    source.version === target.version &&
    source.api === target.apiRevision &&
    source.schema === target.schema &&
    source.managerMatches !== false &&
    !!target.revision &&
    source.revision === target.revision
  )
    return 'current'
  if (
    source.version === target.upgradeFrom &&
    lt(source.version, target.version) &&
    Number.isInteger(source.api) &&
    source.api >= target.firstApiRevision &&
    source.api <= target.apiRevision &&
    /^\d{4}$/.test(source.schema) &&
    source.schema >= target.firstSchema &&
    source.schema <= target.schema
  )
    return 'upgrade'
  throw new ApiError('remote_upgrade_unsafe')
}

function stable(release: Release) {
  const version = release.tag_name.slice(1)
  return (
    !release.draft &&
    !release.prerelease &&
    release.tag_name.startsWith('v') &&
    versionNumber.test(version) &&
    !!valid(version)
  )
}
function schema(release: Release) {
  const baseline = /<!--\s*release-baseline: version=(\S+) schema=(\d{4})\s*-->/.exec(release.body)
  if (!baseline?.[2] || 'v' + baseline[1] !== release.tag_name)
    throw new ApiError('remote_bundle_mismatch')
  return baseline[2]
}
function hash(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}
function bundleName(version: string) {
  return 'yuki-' + version + '-deploy.tar.gz'
}
async function download(url: string, request: typeof fetch) {
  const response = await request(url, { signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new ApiError('server_download_failed')
  return response
}

/** GitHub identifies the assets with SHA-256. Read code at the exact release commit, never main. */
export async function latestRelease(request: typeof fetch = fetch): Promise<ServerRelease> {
  const release = (await (await download(api + '/releases/latest', request)).json()) as Release
  if (!stable(release)) throw new ApiError('remote_bundle_mismatch')
  const version = release.tag_name.slice(1)
  const digest = (name: string) => {
    const value = release.assets.find((asset) => asset.name === name)?.digest
    const sha = /^sha256:([0-9a-f]{64})$/.exec(value ?? '')?.[1]
    if (!sha) throw new ApiError('remote_bundle_mismatch')
    return sha
  }
  const installerSha256 = digest('install.sh'),
    bundleSha256 = digest(bundleName(version))
  const head = schema(release)
  if (version === bundled.version) {
    if (
      installerSha256 !== bundled.installerSha256 ||
      bundleSha256 !== bundled.bundleSha256 ||
      head !== bundled.schema
    )
      throw new ApiError('remote_bundle_mismatch')
    return bundled
  }
  const [releases, commit] = await Promise.all([
    download(api + '/releases?per_page=30', request).then((r) => r.json() as Promise<Release[]>),
    download(api + '/commits/' + release.tag_name, request).then(
      (r) => r.json() as Promise<{ sha: string }>,
    ),
  ])
  const previous = releases
    .filter((r) => stable(r) && lt(r.tag_name, version))
    .sort((a, b) => rcompare(a.tag_name, b.tag_name))[0]
  if (!previous || !/^[0-9a-f]{40}$/.test(commit.sha)) throw new ApiError('remote_bundle_mismatch')
  const read = (path: string, ref = commit.sha) =>
    download(
      'https://raw.githubusercontent.com/' + repository + '/' + ref + '/' + path,
      request,
    ).then((r) => r.text())
  const [client, connector, previousClient] = await Promise.all([
    read('src/yuki/client_api/version.py'),
    read('packages/yuki-agent-connector/src/yuki_agent_connector/__init__.py'),
    read('src/yuki/client_api/version.py', previous.tag_name),
  ])
  const apiRevision = Number(/^CLIENT_API_REVISION = (\d+)$/m.exec(client)?.[1])
  const firstApiRevision = Number(/^CLIENT_API_REVISION = (\d+)$/m.exec(previousClient)?.[1])
  const connectorProtocol = Number(/^PROTOCOL_VERSION = (\d+)$/m.exec(connector)?.[1])
  const connectorVersion = /^__version__ = "([^"]+)"$/m.exec(connector)?.[1]
  if (!firstApiRevision || !apiRevision || !connectorProtocol || !connectorVersion)
    throw new ApiError('remote_bundle_mismatch')
  return {
    version,
    revision: commit.sha,
    firstApiRevision,
    apiRevision,
    connectorVersion,
    connectorProtocol,
    schema: head,
    upgradeFrom: previous.tag_name.slice(1),
    firstSchema: schema(previous),
    installerSha256,
    bundleSha256,
  }
}

export async function withReleaseFiles<T>(
  resources: string,
  target: ServerRelease,
  install: (files: ServerFiles) => Promise<T>,
  request: typeof fetch = fetch,
): Promise<T> {
  const shipped = bundled.version === target.version
  const directory = shipped
    ? join(resources, 'server')
    : await mkdtemp(join(tmpdir(), 'yuki-server-'))
  try {
    const get = async (name: string, digest: string) => {
      const path = join(directory, name)
      const bytes = shipped
        ? await readFile(path)
        : Buffer.from(
            await (
              await download(
                'https://github.com/' +
                  repository +
                  '/releases/download/v' +
                  target.version +
                  '/' +
                  name,
                request,
              )
            ).arrayBuffer(),
          )
      if (hash(bytes) !== digest) throw new ApiError('remote_bundle_mismatch')
      if (!shipped) await writeFile(path, bytes)
      return bytes
    }
    const script = await get('install.sh', target.installerSha256)
    const image = /^BOT_IMAGE="([^"]+)"$/m.exec(script.toString())?.[1]
    if (!image) throw new ApiError('remote_bundle_mismatch')
    const archive = bundleName(target.version)
    await get(archive, target.bundleSha256)
    return await install({
      installer: join(directory, 'install.sh'),
      bundle: join(directory, archive),
      image: image + ':' + target.version,
    })
  } finally {
    if (!shipped) await rm(directory, { recursive: true, force: true })
  }
}
