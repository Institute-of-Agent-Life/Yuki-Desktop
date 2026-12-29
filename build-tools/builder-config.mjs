import { getAppUpdatePublishConfiguration } from 'app-builder-lib/out/publish/PublishManager.js'
import { serializeToYaml } from 'builder-util'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { prerelease, valid } from 'semver'
import { load } from 'js-yaml'
import { checkNativePrebuild } from './native-prebuild.mjs'
import { installLinuxLauncher } from './linux-launcher.mjs'
import {
  checkConnectorPin,
  checkConnectorSource,
  checkConnectorTarget,
  finalizeWindowsConnector,
} from './connector-signing.mjs'

export function signingValue(name) {
  const value = process.env[name]?.trim()
  if (!value) throw Error(`Missing signing setting ${name}`)
  return value
}

export function releaseChannel(version) {
  if (!valid(version) || (prerelease(version) && prerelease(version)[0] !== 'beta'))
    throw Error('Desktop release versions must be stable or beta semver')
  return prerelease(version) ? 'beta' : 'latest'
}
const version = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version
const base = load(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8'))
export default {
  ...base,
  async beforePack(context) {
    checkConnectorPin(context.packager.projectDir)
    await checkConnectorTarget(context, checkConnectorSource(context))
    await checkNativePrebuild(context)
  },
  async afterPack(context) {
    finalizeWindowsConnector(context)
    await installLinuxLauncher(context)
    // In builder 26 the Mac/Windows dir target has no distributable targets. PublishManager
    // skips it, even though AppUpdater still reads this file with a custom provider.
    const { packager, appOutDir, arch, targets, electronPlatformName } = context
    const windows = electronPlatformName === 'win32'
    if (!windows && electronPlatformName !== 'darwin') return
    const path = join(packager.getResourcesDir(appOutDir), 'app-update.yml')
    if (!targets.length) {
      const config = await getAppUpdatePublishConfiguration(packager, null, arch, false)
      writeFileSync(path, serializeToYaml(config))
    }
    if (windows && packager.config.forceCodeSigning) {
      const { publisherName } = load(readFileSync(path, 'utf8'))
      const expected = signingValue('YUKI_WINDOWS_PUBLISHER')
      if (![publisherName].flat().includes(expected))
        throw Error('Missing or mismatched Windows publisher in app-update.yml')
    }
  },
  directories: {
    ...base.directories,
    buildResources: fileURLToPath(new URL('../resources', import.meta.url)),
  },
  // electron-builder's GitHub provider does not infer the feed channel from prerelease versions.
  publish: { ...base.publish, channel: releaseChannel(version) },
}
