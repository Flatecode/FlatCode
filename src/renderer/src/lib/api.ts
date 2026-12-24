import type { InvokeChannel } from '@shared/channels'
import type { IpcInput, IpcOutputs } from '@shared/ipc'

type NoInput = { [C in InvokeChannel]: IpcInput<C> extends undefined ? C : never }[InvokeChannel]

/** Calls the main process and turns a reported failure into a thrown Error. */
export async function api<C extends NoInput>(channel: C): Promise<IpcOutputs[C]>
export async function api<C extends InvokeChannel>(channel: C, input: IpcInput<C>): Promise<IpcOutputs[C]>
export async function api<C extends InvokeChannel>(channel: C, input?: IpcInput<C>): Promise<IpcOutputs[C]> {
  const result = await window.flatcode.invoke(channel, input as IpcInput<C>)
  if (!result.ok) throw new Error(result.error)
  return result.value
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
