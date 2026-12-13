// Node only. MacUpdater imports this OS event source instead of loading Electron.
import { EventEmitter } from 'node:events'
export const autoUpdater = new EventEmitter()
export const safeStorage = undefined
