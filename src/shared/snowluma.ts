export const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export type SnowLumaAction = 'start' | 'stop' | 'restart' | 'disable'

const ALLOWED_ACTIONS = new Set<SnowLumaAction>(['start', 'stop', 'restart', 'disable'])

/**
 * Enables SnowLuma in a Yuki deployment directory with the backend's own script, which writes
 * `.env` (`yuki setup snowluma`) and recreates the Bot with SnowLuma. Shown to the operator for a
 * server reached only by URL; an SSH-managed server runs the same line. The local deployment runs
 * the script's two Compose steps itself (`LocalBot.enableSnowLuma`), since Windows has no sh.
 */
export const snowLumaCommand = (image: string) => `sh deploy/snowluma.sh ${quote(image.trim())}`
/** The same line on an SSH-managed server: in its deployment directory, as the deployment's owner. */
export const snowLumaOnServer = (directory: string, image: string, sudo: string) =>
  `cd ${quote(directory)} && ${sudo}${snowLumaCommand(image)}`

/** Independent SnowLuma lifecycle command (`start` / `stop` / `restart` / `disable`). */
export const snowLumaActionCommand = (action: SnowLumaAction) => {
  if (!ALLOWED_ACTIONS.has(action)) throw new Error(`unsupported_snowluma_action:${action}`)
  return `sh deploy/snowluma.sh ${action}`
}

/** Runs an independent SnowLuma lifecycle command on an SSH-managed server. */
export const snowLumaActionOnServer = (
  directory: string,
  action: SnowLumaAction,
  sudo: string,
) => `cd ${quote(directory)} && ${sudo}${snowLumaActionCommand(action)}`
