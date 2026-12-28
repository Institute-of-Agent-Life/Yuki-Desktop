import { Arch } from 'builder-util'
import { checkNativePrebuild } from './native-prebuild.mjs'

await checkNativePrebuild({ electronPlatformName: process.platform, arch: Arch[process.arch] })
