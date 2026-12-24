import type { ApprovalDecision, PermissionMode } from '@shared/types'
import type { Permission } from '../tools/types'
import { AbortError } from '../util'

/** Whether a call may run now or the user has to be asked first. */
export function decide(mode: PermissionMode, permission: Permission, remembered: ReadonlySet<string>): 'allow' | 'ask' {
  if (permission.kind === 'none') return 'allow'
  if (permission.remember && remembered.has(permission.remember.key)) return 'allow'
  // Leaving the project folder needs a yes in every mode, Full auto included.
  if (permission.kind === 'outside') return 'ask'
  if (mode === 'full') return 'allow'
  if (mode === 'edits' && permission.kind === 'edit') return 'allow'
  return 'ask'
}

interface Pending {
  chatId: string
  resolve: (decision: ApprovalDecision) => void
}

/** Open questions to the user. Each is answered once, or withdrawn when the run stops. */
export class ApprovalBroker {
  private readonly pending = new Map<string, Pending>()

  wait(id: string, chatId: string, signal: AbortSignal): Promise<ApprovalDecision> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new AbortError())
      const onAbort = (): void => {
        this.pending.delete(id)
        reject(new AbortError())
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, {
        chatId,
        resolve: (decision) => {
          signal.removeEventListener('abort', onAbort)
          this.pending.delete(id)
          resolve(decision)
        }
      })
    })
  }

  answer(id: string, decision: ApprovalDecision): void {
    this.pending.get(id)?.resolve(decision)
  }
}
