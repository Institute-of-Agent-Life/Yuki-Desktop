import { parseDn } from 'builder-util-runtime'
import { signingValue } from './build-tools/builder-config.mjs'

const publisherName = signingValue('YUKI_WINDOWS_PUBLISHER')
if (!parseDn(publisherName).get('CN')) throw Error('Set the certificate publisher DN including CN')

export default {
  extends: 'build-tools/builder-config.mjs',
  forceCodeSigning: true,
  win: {
    azureSignOptions: {
      publisherName,
      endpoint: signingValue('YUKI_AZURE_SIGNING_ENDPOINT'),
      certificateProfileName: signingValue('YUKI_AZURE_CERTIFICATE_PROFILE'),
      codeSigningAccountName: signingValue('YUKI_AZURE_SIGNING_ACCOUNT'),
    },
  },
}
