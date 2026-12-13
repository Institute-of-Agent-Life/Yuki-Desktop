import type { Connection } from './api'

export const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export type SnowLumaAction = 'start' | 'stop' | 'restart' | 'disable'

// A forwarded SSH connection also has a loopback base URL.
export function directComposeAddress(connection: Connection) {
  if (connection.transport?.kind === 'ssh') return
  const url = new URL(connection.baseUrl)
  if (
    url.protocol === 'http:' &&
    url.pathname === '/' &&
    ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  )
    return url
}

/** The one-argument form also works on old servers. A literal image named like a
 * subcommand requires explicit enable so a new server won't execute that action. */
export const snowLumaCommand = (image: string) => {
  const value = image.trim()
  const explicit = /^(enable|start|stop|restart|disable|status|logs|help|-h|--help)$/.test(value)
  return `sh deploy/snowluma.sh ${explicit ? 'enable ' : ''}${quote(value)}`
}
export const snowLumaOnServer = (directory: string, image: string, sudo: string) =>
  `cd ${quote(directory)} && ${sudo}${snowLumaCommand(image)}`

export const snowLumaSetup = (mount: string, ...option: ['--image', string] | ['--disable']) => [
  'run',
  '--rm',
  '--no-deps',
  '-T',
  '--user',
  '0:0',
  '--entrypoint',
  'yuki',
  '--volume',
  mount,
  'bot',
  'setup',
  'snowluma',
  '--deployment-root',
  '/deploy',
  ...option,
]

/** Older deploy/snowluma.sh scripts treat any single argument as an image. Use
 * Compose directly and let the deployed Bot accept --disable before stopping QQ. */
export function snowLumaSteps(action: SnowLumaAction, mount: string): string[][] {
  switch (action) {
    case 'start':
      return [['up', '-d', '--no-deps', 'snowluma']]
    case 'stop':
      return [['--profile', 'snowluma', 'stop', 'snowluma']]
    case 'restart':
      return [['up', '-d', '--no-deps', '--force-recreate', 'snowluma']]
    case 'disable':
      return [
        snowLumaSetup(mount, '--disable'),
        ['--profile', 'snowluma', 'stop', 'snowluma'],
        ['--profile', 'snowluma', 'rm', '-f', 'snowluma'],
        ['up', '-d', '--no-deps', 'bot'],
      ]
    default:
      throw new Error('unsupported_snowluma_action')
  }
}

export function snowLumaActionOnServer(directory: string, action: SnowLumaAction, sudo: string) {
  const commands = snowLumaSteps(action, '"$PWD:/deploy"').map(
    (args) => `${sudo}docker compose ${args.join(' ')}`,
  )
  return [`cd ${quote(directory)}`, ...commands].join(' && ')
}
