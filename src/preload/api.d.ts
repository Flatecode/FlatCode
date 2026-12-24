import type { EventChannel, InvokeChannel } from '@shared/channels'
import type { IpcEvents, IpcInput, IpcOutputs, IpcResult } from '@shared/ipc'

export interface FlatCodeBridge {
  invoke<C extends InvokeChannel>(channel: C, input: IpcInput<C>): Promise<IpcResult<IpcOutputs[C]>>
  on<C extends EventChannel>(channel: C, listener: (payload: IpcEvents[C]) => void): () => void
}

declare global {
  interface Window {
    flatcode: FlatCodeBridge
  }
}
