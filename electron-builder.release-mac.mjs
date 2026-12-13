import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { signingValue } from './build-tools/builder-config.mjs'

// Builder selects the certificate class itself and rejects a prefixed identity.
const name = signingValue('YUKI_MAC_SIGNING_IDENTITY')
const identity = name.replace(/^Developer ID Application: /, '')

export default {
  extends: 'build-tools/builder-config.mjs',
  forceCodeSigning: true,
  mac: {
    identity,
    type: 'distribution',
    sign: 'build-tools/sign-mac.mjs',
    notarize: true,
  },
  dmg: { sign: true, writeUpdateInfo: false },
  afterSign({ appOutDir, packager }) {
    // With a custom signer, builder may continue without an identity or notary credentials.
    // Verify the app before both archive targets, including the ZIP used by Squirrel.
    const app = join(appOutDir, packager.appInfo.productFilename + '.app')
    const subject = JSON.stringify('Developer ID Application: ' + identity)
    execFileSync('codesign', [
      '--verify',
      '--deep',
      '--strict',
      '-R',
      'anchor apple generic and certificate leaf[subject.CN] = ' + subject,
      app,
    ])
    execFileSync('xcrun', ['stapler', 'validate', app])
  },
}
