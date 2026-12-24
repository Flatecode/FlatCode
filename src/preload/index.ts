import { contextBridge, ipcRenderer } from 'electron'
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/channels'

const invokable = new Set<string>(INVOKE_CHANNELS)
const subscribable = new Set<string>(EVENT_CHANNELS)

contextBridge.exposeInMainWorld('flatcode', {
  invoke(channel: string, input: unknown): Promise<unknown> {
    if (!invokable.has(channel)) return Promise.reject(new Error('Unknown channel'))
    return ipcRenderer.invoke(channel, input)
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (!subscribable.has(channel)) throw new Error('Unknown channel')
    // The IpcRendererEvent is deliberately not passed on: it would expose ipcRenderer.
    const wrapped = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  }
})
