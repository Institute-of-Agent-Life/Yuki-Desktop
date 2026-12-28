import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lt, major, valid } from 'semver'
import bundled from '../../contracts/ssh-server.json' with { type: 'json' }
import type { ServerBuild, ServerFiles, ServerRelease } from '../shared/server-updates'
import { ApiError } from './api/client'

const repository = 'YuanYeYouTao/Yuki'
const api = 'https://api.github.com/repos/' + repository
const metadataName = 'yuki-release.json'
type ReleaseMetadata = Omit<
  Required<ServerRelease>,
  'installerSha256' | 'bundleSha256' | 'previousRevision'
> & { sha256: Record<string, string> }
type Release = {
  tag_name: string
  draft: boolean
  prerelease: boolean
  body: string
  assets: { name: string; digest: string }[]
}

/** Inspect the running Bot identically over local Docker and SSH. Older builds
 * exposed a single supported protocol before they advertised a lower bound. */
export const serverBuildProbe = `import sqlite3
from yuki import __version__
from yuki.client_api.version import CLIENT_API_REVISION
from yuki.config import Settings
from yuki.external_agents import service
with sqlite3.connect(Settings().sqlite_path.resolve().as_uri() + "?mode=ro", uri=True) as db:
    [(head,)] = db.execute("SELECT version_num FROM alembic_version")
    [(identity,)] = db.execute("SELECT id FROM character_profile")
facts = dict(
    version=__version__, api=CLIENT_API_REVISION, schema=head, id=identity,
    connectorProtocol=service.CONNECTOR_PROTOCOL,
    minConnectorProtocol=getattr(service, "MIN_CONNECTOR_PROTOCOL", service.CONNECTOR_PROTOCOL),
)`

function schemaNumber(value: string) {
  return /^\d{4}$/.test(value)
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
  // The installer carries every step within a major version; an older major has its own guide.
  if (
    valid(source.version) &&
    lt(source.version, target.version) &&
    major(source.version) === major(target.version) &&
    source.api <= target.apiRevision &&
    schemaNumber(source.schema) &&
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
    valid(version) === version &&
    !version.includes('-')
  )
}
function legacySchema(release: Release) {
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
function assetUrl(version: string, name: string) {
  return `https://github.com/${repository}/releases/download/v${version}/${name}`
}
async function download(url: string, request: typeof fetch) {
  const response = await request(url, { signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new ApiError('server_download_failed')
  return response
}

/** Bind the release metadata to both the tagged commit and the actual deployment assets. */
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
  const hasMetadata = release.assets.some((asset) => asset.name === metadataName)
  if (version === bundled.version) {
    if (installerSha256 !== bundled.installerSha256 || bundleSha256 !== bundled.bundleSha256)
      throw new ApiError('remote_bundle_mismatch')
    if (!hasMetadata) {
      if (legacySchema(release) !== bundled.schema) throw new ApiError('remote_bundle_mismatch')
      return bundled
    }
  }
  const commit = (await (await download(api + '/commits/' + release.tag_name, request)).json()) as {
    sha: string
  }
  if (!/^[0-9a-f]{40}$/.test(commit.sha)) throw new ApiError('remote_bundle_mismatch')
  if (hasMetadata) {
    const file = await download(assetUrl(version, metadataName), request)
    const bytes = Buffer.from(await file.arrayBuffer())
    if (hash(bytes) !== digest(metadataName)) throw new ApiError('remote_bundle_mismatch')
    const info = JSON.parse(bytes.toString()) as ReleaseMetadata
    if (
      info?.version !== version ||
      info.revision !== commit.sha ||
      info.sha256?.['install.sh'] !== installerSha256 ||
      info.sha256?.[bundleName(version)] !== bundleSha256 ||
      typeof info.schema !== 'string' ||
      !schemaNumber(info.schema) ||
      !Number.isSafeInteger(info.apiRevision) ||
      !Number.isSafeInteger(info.minConnectorProtocol) ||
      !Number.isSafeInteger(info.connectorProtocol) ||
      info.minConnectorProtocol > info.connectorProtocol ||
      (version === bundled.version &&
        (info.revision !== bundled.revision || info.schema !== bundled.schema))
    )
      throw new ApiError('remote_bundle_mismatch')
    return {
      version,
      revision: commit.sha,
      apiRevision: info.apiRevision,
      schema: info.schema,
      installerSha256,
      bundleSha256,
      minConnectorProtocol: info.minConnectorProtocol,
      connectorProtocol: info.connectorProtocol,
      connectorVersion: info.connectorVersion,
      packagedConnectorProtocol: info.packagedConnectorProtocol,
      pluginApi: info.pluginApi,
    }
  }
  // Older releases only published a schema marker and constants at the tagged commit.
  const head = legacySchema(release)
  const read = (path: string) =>
    download(
      'https://raw.githubusercontent.com/' + repository + '/' + commit.sha + '/' + path,
      request,
    ).then((r) => r.text())
  const [client, connector] = await Promise.all([
    read('src/yuki/client_api/version.py'),
    read('packages/yuki-agent-connector/src/yuki_agent_connector/__init__.py'),
  ])
  const apiRevision = Number(/^CLIENT_API_REVISION = (\d+)$/m.exec(client)?.[1])
  const connectorProtocol = Number(/^PROTOCOL_VERSION = (\d+)$/m.exec(connector)?.[1])
  const connectorVersion = /^__version__ = "([^"]+)"$/m.exec(connector)?.[1]
  if (!apiRevision || !connectorProtocol || !connectorVersion)
    throw new ApiError('remote_bundle_mismatch')
  return {
    version,
    revision: commit.sha,
    apiRevision,
    connectorVersion,
    connectorProtocol,
    schema: head,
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
        : Buffer.from(await (await download(assetUrl(target.version, name), request)).arrayBuffer())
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
