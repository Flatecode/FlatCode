import { z } from 'zod'
import type { EventChannel, InvokeChannel } from './channels'
import type {
  AgentEvent,
  AppInfo,
  Chat,
  ChatSummary,
  ContextUsage,
  FileChange,
  FileContents,
  FileEntry,
  KeyStatus,
  ConnectResult,
  McpServerView,
  McpTestResult,
  ModelList,
  ProcessEvent,
  ProcessInfo,
  Project,
  RunState,
  Settings,
  TerminalEvent
} from './types'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const absPath = z.string().min(1).max(4096)
const relPath = z.string().max(4096)
const none = z.undefined()

export const permissionMode = z.enum(['ask', 'edits', 'full'])

export const settingsSchema = z.object({
  theme: z.enum(['system', 'dark', 'light']),
  defaultModel: z.string().max(200).nullable(),
  defaultMode: permissionMode,
  reasoningEffort: z.enum(['low', 'medium', 'high']),
  stepLimit: z.number().int().min(1).max(500),
  commandTimeoutSec: z.number().int().min(5).max(3600),
  searchProvider: z.enum(['auto', 'duckduckgo', 'groq']),
  shell: z.enum(['auto', 'bash', 'pwsh', 'powershell', 'cmd'])
})

const secretEntry = z.object({
  name: z.string().trim().min(1).max(200).regex(/^[^\s=:]+$/, 'Names cannot contain spaces, "=" or ":"'),
  value: z.string().max(20_000).nullable()
})

export const mcpServerInput = z.object({
  name: z.string().trim().min(1, 'Give the server a name').max(60),
  enabled: z.boolean(),
  transport: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('stdio'),
      command: z.string().trim().min(1, 'Enter the command that starts the server').max(2000),
      args: z.array(z.string().max(4000)).max(100),
      env: z.array(secretEntry).max(100)
    }),
    z.object({
      type: z.literal('http'),
      url: z.url({ protocol: /^https?$/, error: 'Enter a full http:// or https:// URL' }).max(2000),
      headers: z.array(secretEntry).max(100)
    })
  ])
})

/** Input validators. The main process runs these on every call before a handler sees the data. */
export const ipcInputs = {
  'app:info': none,
  'app:open-external': z.object({ url: z.url({ protocol: /^https?$/ }).max(8000) }),
  'app:set-title-bar': z.object({ dark: z.boolean() }),
  'settings:get': none,
  'settings:update': settingsSchema.partial(),
  'key:status': none,
  'key:set': z.object({ key: z.string().trim().min(8).max(400).regex(/^[\x21-\x7e]+$/) }),
  'key:clear': none,
  'models:list': z.object({ refresh: z.boolean() }),
  'projects:list': none,
  'projects:pick': none,
  'projects:open': z.object({ path: absPath }),
  'projects:remove': z.object({ path: absPath }),
  'files:list': z.object({ projectPath: absPath, path: relPath }),
  'files:read': z.object({ projectPath: absPath, path: relPath }),
  'chats:list': none,
  'chats:create': z.object({ projectPath: absPath }),
  'chats:get': z.object({ chatId: id }),
  'chats:update': z.object({
    chatId: id,
    model: z.string().max(200).optional(),
    mode: permissionMode.optional(),
    title: z.string().trim().min(1).max(200).optional()
  }),
  'chats:delete': z.object({ chatId: id }),
  'agent:send': z.object({ chatId: id, text: z.string().trim().min(1).max(200_000) }),
  'agent:continue': z.object({ chatId: id }),
  'agent:stop': z.object({ chatId: id }),
  'agent:approve': z.object({ approvalId: id, decision: z.enum(['once', 'remember', 'deny']) }),
  'agent:state': z.object({ chatId: id }),
  'changes:list': z.object({ chatId: id }),
  'changes:accept': z.object({ chatId: id, path: relPath }),
  'changes:reject': z.object({ chatId: id, path: relPath, force: z.boolean() }),
  'terminal:create': z.object({
    projectPath: absPath,
    cols: z.number().int().min(2).max(1000),
    rows: z.number().int().min(1).max(1000)
  }),
  'terminal:write': z.object({ id, data: z.string().max(1_000_000) }),
  'terminal:resize': z.object({
    id,
    cols: z.number().int().min(2).max(1000),
    rows: z.number().int().min(1).max(1000)
  }),
  'terminal:kill': z.object({ id }),
  'processes:list': none,
  'processes:output': z.object({ id }),
  'processes:stop': z.object({ id }),
  'mcp:list': none,
  'mcp:save': z.object({ id: id.nullable(), server: mcpServerInput }),
  'mcp:remove': z.object({ id }),
  'mcp:set-enabled': z.object({ id, enabled: z.boolean() }),
  'mcp:reconnect': z.object({ id }),
  'mcp:test': z.object({ id: id.nullable(), server: mcpServerInput }),
  'mcp:connect-service': z.discriminatedUnion('service', [
    z.object({
      service: z.literal('github'),
      token: z.string().trim().regex(/^[\x21-\x7e]{20,500}$/, 'That does not look like a GitHub token.')
    }),
    z.object({ service: z.literal('roblox') })
  ])
} satisfies Record<InvokeChannel, z.ZodType>

export interface IpcOutputs {
  'app:info': AppInfo
  'app:open-external': void
  'app:set-title-bar': void
  'settings:get': Settings
  'settings:update': Settings
  'key:status': KeyStatus
  'key:set': KeyStatus
  'key:clear': KeyStatus
  'models:list': ModelList
  'projects:list': Project[]
  'projects:pick': Project | null
  'projects:open': Project
  'projects:remove': void
  'files:list': FileEntry[]
  'files:read': FileContents
  'chats:list': ChatSummary[]
  'chats:create': Chat
  'chats:get': Chat
  'chats:update': Chat
  'chats:delete': void
  'agent:send': void
  'agent:continue': void
  'agent:stop': void
  'agent:approve': void
  'agent:state': { run: RunState; usage: ContextUsage | null }
  'changes:list': FileChange[]
  'changes:accept': void
  'changes:reject': { conflict: boolean }
  'terminal:create': { id: string; shell: string }
  'terminal:write': void
  'terminal:resize': void
  'terminal:kill': void
  'processes:list': ProcessInfo[]
  'processes:output': { text: string }
  'processes:stop': void
  'mcp:list': McpServerView[]
  'mcp:save': McpServerView
  'mcp:remove': void
  'mcp:set-enabled': McpServerView
  'mcp:reconnect': McpServerView
  'mcp:test': McpTestResult
  'mcp:connect-service': ConnectResult
}

export type IpcInput<C extends InvokeChannel> = z.input<(typeof ipcInputs)[C]>
export type IpcParsed<C extends InvokeChannel> = z.output<(typeof ipcInputs)[C]>

export interface IpcEvents {
  'agent:event': AgentEvent
  'terminal:event': TerminalEvent
  'processes:event': ProcessEvent
  'mcp:changed': McpServerView[]
  'files:changed': { projectPath: string }
}
type _EventsCovered = EventChannel extends keyof IpcEvents ? true : never
export const _eventsCovered: _EventsCovered = true

/** Errors cross IPC as data so the renderer gets a clean message instead of a stack trace. */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string }
