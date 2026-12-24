import type { PermissionMode } from '@shared/types'

export const MODES: Record<PermissionMode, { label: string; description: string }> = {
  ask: { label: 'Ask every time', description: 'You approve each edit, command and web request.' },
  edits: { label: 'Auto-accept edits', description: 'File edits in the project run. Commands and web requests ask.' },
  full: { label: 'Full auto', description: 'Everything runs, except leaving the project folder.' }
}
