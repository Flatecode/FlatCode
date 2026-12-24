/** Types shared by the main process and the renderer. No runtime code that needs Node or the DOM. */

export type PermissionMode = 'ask' | 'edits' | 'full'
export type Theme = 'system' | 'dark' | 'light'
export type ReasoningEffort = 'low' | 'medium' | 'high'
export type SearchProvider = 'auto' | 'duckduckgo' | 'groq'
export type ShellChoice = 'auto' | 'bash' | 'pwsh' | 'powershell' | 'cmd'

export interface Settings {
  theme: Theme
  /** null means "pick the strongest available model". */
  defaultModel: string | null
  defaultMode: PermissionMode
  reasoningEffort: ReasoningEffort
  stepLimit: number
  commandTimeoutSec: number
  searchProvider: SearchProvider
  shell: ShellChoice
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  defaultModel: null,
  defaultMode: 'ask',
  reasoningEffort: 'medium',
  stepLimit: 50,
  commandTimeoutSec: 120,
  searchProvider: 'auto',
  shell: 'auto'
}

export interface Project {
  path: string
  name: string
  lastOpenedAt: number
  /** False when the folder has been moved or deleted since it was added. */
  exists: boolean
}

export interface KeyStatus {
  hasKey: boolean
  /** True when the key in use came with the app rather than from the user. */
  builtIn: boolean
  /** Last four characters, so the user can tell keys apart. */
  hint: string | null
  /** False when the OS offers no encryption and the key is only held in memory. */
  persisted: boolean
}

export interface ModelInfo {
  id: string
  ownedBy: string
  contextWindow: number
  maxOutput: number
}

export interface ModelList {
  models: ModelInfo[]
  recommended: string | null
}

export type TodoStatus = 'pending' | 'in_progress' | 'completed'
export interface Todo {
  content: string
  status: TodoStatus
}

export interface ToolCall {
  id: string
  name: string
  /** Raw JSON string exactly as the model produced it. */
  arguments: string
}

export interface Source {
  title: string
  url: string
  snippet?: string
}

export type ToolDisplay =
  | { type: 'diff'; path: string; before: string; after: string; isNew: boolean }
  | { type: 'command'; command: string; cwd: string; exitCode: number | null; processId?: string }
  | { type: 'sources'; provider?: string; sources: Source[] }
  | { type: 'todos'; todos: Todo[] }
  | { type: 'text' }

export type ToolStatus = 'pending' | 'awaiting' | 'running' | 'done' | 'error' | 'denied' | 'cancelled'

export interface UserItem {
  kind: 'user'
  id: string
  at: number
  text: string
}
export interface AssistantItem {
  kind: 'assistant'
  id: string
  at: number
  model: string
  text: string
  reasoning: string
  toolCalls: ToolCall[]
  streaming?: boolean
}
export interface ToolItem {
  kind: 'tool'
  id: string
  at: number
  callId: string
  name: string
  /** Short human summary, such as the path or the command. */
  title: string
  status: ToolStatus
  /** What the model sees. */
  output: string
  display: ToolDisplay
  approval?: ApprovalRequest
  endedAt?: number
}
export interface NoticeItem {
  kind: 'notice'
  id: string
  at: number
  level: 'info' | 'warning' | 'error'
  text: string
  action?: 'continue' | 'retry' | 'settings'
  /** Also shown to the model, as a message from the app rather than from the user. */
  modelText?: string
}
export type ChatItem = UserItem | AssistantItem | ToolItem | NoticeItem

export interface ApprovalRequest {
  id: string
  /** Why the user is being asked, in one sentence. */
  reason: string
  /** Label for the "stop asking" button, absent when every call must be approved. */
  rememberLabel?: string
}
export type ApprovalDecision = 'once' | 'remember' | 'deny'

export interface FileChange {
  path: string
  /** null when the agent created the file. */
  before: string | null
  /** null when the file no longer exists on disk. */
  after: string | null
}

export interface ChatSummary {
  id: string
  projectPath: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface Chat extends ChatSummary {
  model: string | null
  mode: PermissionMode
  items: ChatItem[]
  todos: Todo[]
  /** Older items replaced by a summary when talking to the model. The user still sees them all. */
  summary: { text: string; throughItemId: string } | null
  /** Original contents of files the agent changed, keyed by project-relative path. */
  baselines: Record<string, { before: string | null; written: string }>
}

export type RunPhase = 'idle' | 'thinking' | 'tools' | 'waiting' | 'retrying' | 'summarizing'
export interface RunState {
  phase: RunPhase
  step: number
  message?: string
  /** Epoch ms when a rate-limit wait ends. */
  retryAt?: number
  /** Messages the user sent mid-run, delivered before the next step. */
  queued?: string[]
}

export interface ContextUsage {
  used: number
  budget: number
}

export type AgentEvent =
  | { type: 'item'; chatId: string; item: ChatItem }
  | { type: 'delta'; chatId: string; itemId: string; field: 'text' | 'reasoning' | 'output'; text: string }
  | { type: 'remove-item'; chatId: string; itemId: string }
  | { type: 'run'; chatId: string; run: RunState }
  | { type: 'todos'; chatId: string; todos: Todo[] }
  | { type: 'chat-meta'; chat: ChatSummary }
  | { type: 'usage'; chatId: string; usage: ContextUsage }
  | { type: 'changes'; chatId: string; count: number }

export interface FileEntry {
  name: string
  path: string
  dir: boolean
}
export type FileContents =
  | { kind: 'text'; path: string; text: string }
  | { kind: 'unsupported'; path: string; reason: string }

export interface ProcessInfo {
  id: string
  command: string
  running: boolean
  exitCode: number | null
  startedAt: number
}

export type TerminalEvent =
  | { type: 'data'; id: string; data: string }
  | { type: 'exit'; id: string; exitCode: number }

export type ProcessEvent =
  | { type: 'list'; processes: ProcessInfo[] }
  | { type: 'data'; id: string; data: string }

export const MCP_MAX_ENABLED = 10

/** A secret value going to the renderer is always null, meaning "stored, unchanged". */
export interface McpSecretEntry {
  name: string
  value: string | null
}
export type McpTransport =
  | { type: 'stdio'; command: string; args: string[]; env: McpSecretEntry[] }
  | { type: 'http'; url: string; headers: McpSecretEntry[] }

export interface McpServerInput {
  name: string
  enabled: boolean
  transport: McpTransport
}
export type McpStatus = 'off' | 'connecting' | 'connected' | 'error'
export interface McpToolInfo {
  name: string
  description: string
}
export interface McpServerView extends McpServerInput {
  id: string
  status: McpStatus
  error: string | null
  tools: McpToolInfo[]
}
/** Services with their own Connect button. */
export type ServiceId = 'github' | 'roblox'
export type ConnectRequest = { service: 'github'; token: string } | { service: 'roblox' }
export interface ConnectResult {
  server: McpServerView
  account: string | null
}
/** Recognizes a connector to a known service, however it was added. */
export function serviceOf(transport: McpTransport): ServiceId | null {
  if (transport.type === 'http') return /^https:\/\/api\.githubcopilot\.com\//i.test(transport.url) ? 'github' : null
  return /roblox.*[\\/](mcp\.bat|StudioMCP)$/i.test([transport.command, ...transport.args].join(' ')) ? 'roblox' : null
}

export type McpTestResult = { ok: true; tools: McpToolInfo[] } | { ok: false; error: string }

export interface AppInfo {
  version: string
  platform: string
  encryptionAvailable: boolean
}
