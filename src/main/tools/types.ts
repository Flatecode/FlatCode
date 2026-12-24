import type { z } from 'zod'
import type { Chat, Settings, ToolDisplay } from '@shared/types'
import type { FileTracker } from './file-tracker'

/** What a tool call needs from the user before it may run. */
export type Permission =
  | { kind: 'none' }
  | {
      kind: 'edit' | 'command' | 'web' | 'mcp' | 'outside'
      reason: string
      /** Remembering this key skips the question for the rest of the chat. */
      remember?: { key: string; label: string }
    }

export interface ToolOutput {
  text: string
  display?: ToolDisplay
  isError?: boolean
}

export interface ToolContext {
  chat: Chat
  projectPath: string
  settings: Settings
  signal: AbortSignal
  files: FileTracker
  /** Upper bound for tool output, scaled to the model's context budget. */
  maxOutputChars: number
  /** Streams live output to the tool card. */
  onOutput: (text: string) => void
}

/**
 * A call that has been validated but has had no effect yet. `display` is the exact diff or
 * command shown for approval, and `execute` performs exactly that.
 */
export interface PreparedCall {
  title: string
  display: ToolDisplay
  permission: Permission
  execute: () => Promise<ToolOutput>
}

export interface Tool {
  name: string
  description: string
  parameters: Record<string, unknown>
  /** `args` is unvalidated model output. Throws ToolInputError when it is unusable. */
  prepare: (args: unknown, ctx: ToolContext) => Promise<PreparedCall>
}

/** A mistake the model can correct. The message is sent back to it as the tool result. */
export class ToolInputError extends Error {}

export interface ToolSpec<S extends z.ZodType> {
  name: string
  description: string
  input: S
  prepare: (input: z.output<S>, ctx: ToolContext) => Promise<PreparedCall>
}
