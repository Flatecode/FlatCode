import { create } from 'zustand'
import {
  DEFAULT_SETTINGS,
  type AgentEvent,
  type AppInfo,
  type Chat,
  type ChatItem,
  type ChatSummary,
  type ContextUsage,
  type KeyStatus,
  type ServiceId,
  type McpServerView,
  type ModelInfo,
  type PermissionMode,
  type ProcessInfo,
  type Project,
  type RunState,
  type Settings
} from '@shared/types'
import { api, messageOf } from './api'

export type PanelTab = 'files' | 'changes' | 'terminal'
export type SettingsTab = 'groq' | 'agent' | 'connectors' | 'appearance' | 'shortcuts'
export interface Toast {
  id: number
  text: string
  tone: 'info' | 'error'
}
export interface DiffView {
  path: string
  before: string
  after: string
}
interface ModelsState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  models: ModelInfo[]
  recommended: string | null
  error: string | null
}

const IDLE: RunState = { phase: 'idle', step: 0 }

export interface AppState {
  ready: boolean
  fatal: string | null
  info: AppInfo | null
  settings: Settings
  key: KeyStatus
  models: ModelsState
  projects: Project[]
  projectPath: string | null
  chats: ChatSummary[]
  chat: Chat | null
  chatLoading: boolean
  /** Choices made before the first message creates the chat. */
  draft: { model: string | null; mode: PermissionMode }
  runs: Record<string, RunState>
  usage: Record<string, ContextUsage>
  changeCount: number
  connectors: McpServerView[]
  processes: ProcessInfo[]
  setupSkipped: boolean
  sidebarOpen: boolean
  sidebarWidth: number
  panelOpen: boolean
  panelWidth: number
  panelTab: PanelTab
  /** File to show in the Files tab. */
  openFile: string | null
  /** One-off diff from a tool card, shown above the list of changes. */
  openDiff: DiffView | null
  /** Bumped when files on disk may have changed. */
  filesVersion: number
  settingsTab: SettingsTab | null
  /** The service being connected, on the Connectors tab. */
  connecting: ServiceId | null
  paletteOpen: boolean
  toasts: Toast[]
}

const saved = (key: string, fallback: number): number => Number(localStorage.getItem(key)) || fallback

export const useApp = create<AppState>(() => ({
  ready: false,
  fatal: null,
  info: null,
  settings: DEFAULT_SETTINGS,
  key: { hasKey: false, builtIn: false, hint: null, persisted: false },
  models: { status: 'idle', models: [], recommended: null, error: null },
  projects: [],
  projectPath: null,
  chats: [],
  chat: null,
  chatLoading: false,
  draft: { model: null, mode: 'ask' },
  runs: {},
  usage: {},
  changeCount: 0,
  connectors: [],
  processes: [],
  setupSkipped: false,
  sidebarOpen: true,
  sidebarWidth: saved('sidebarWidth', 248),
  panelOpen: localStorage.getItem('panelOpen') !== 'false',
  panelWidth: saved('panelWidth', 460),
  panelTab: 'files',
  openFile: null,
  openDiff: null,
  filesVersion: 0,
  settingsTab: null,
  connecting: null,
  paletteOpen: false,
  toasts: []
}))

const set = useApp.setState
const get = useApp.getState

export const runOf = (state: AppState): RunState => (state.chat ? (state.runs[state.chat.id] ?? IDLE) : IDLE)

let toastId = 0
export function toast(text: string, tone: Toast['tone'] = 'info'): void {
  const id = ++toastId
  set((state) => ({ toasts: [...state.toasts.slice(-3), { id, text, tone }] }))
  setTimeout(() => dismissToast(id), tone === 'error' ? 8000 : 3500)
}
export function dismissToast(id: number): void {
  set((state) => ({ toasts: state.toasts.filter((entry) => entry.id !== id) }))
}

/** Runs an action and shows its error, for buttons that have no better place for one. */
export async function attempt<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action()
  } catch (error) {
    toast(messageOf(error), 'error')
    return undefined
  }
}

export async function boot(): Promise<void> {
  subscribe()
  try {
    const [info, settings, key, projects, chats, connectors, processes] = await Promise.all([
      api('app:info'),
      api('settings:get'),
      api('key:status'),
      api('projects:list'),
      api('chats:list'),
      api('mcp:list'),
      api('processes:list')
    ])
    const projectPath = projects.find((project) => project.exists)?.path ?? null
    set({
      info,
      settings,
      key,
      projects,
      chats,
      connectors,
      processes,
      projectPath,
      draft: { model: null, mode: settings.defaultMode },
      ready: true
    })
    if (key.hasKey) void loadModels()
  } catch (error) {
    set({ fatal: messageOf(error), ready: true })
  }
}

function subscribe(): void {
  window.flatcode.on('agent:event', applyAgentEvent)
  window.flatcode.on('mcp:changed', (connectors) => set({ connectors }))
  window.flatcode.on('processes:event', (event) => {
    if (event.type === 'list') set({ processes: event.processes })
  })
  window.flatcode.on('files:changed', ({ projectPath }) => {
    if (projectPath === get().projectPath) set((state) => ({ filesVersion: state.filesVersion + 1 }))
  })
}

function applyAgentEvent(event: AgentEvent): void {
  if (event.type === 'chat-meta') {
    set((state) => ({
      chats: [event.chat, ...state.chats.filter((chat) => chat.id !== event.chat.id)].sort((a, b) => b.updatedAt - a.updatedAt),
      chat: state.chat?.id === event.chat.id ? { ...state.chat, ...event.chat } : state.chat
    }))
    return
  }
  if (event.type === 'run') {
    set((state) => ({ runs: { ...state.runs, [event.chatId]: event.run } }))
    return
  }
  if (event.type === 'usage') {
    set((state) => ({ usage: { ...state.usage, [event.chatId]: event.usage } }))
    return
  }
  set((state) => {
    const { chat } = state
    if (!chat || chat.id !== event.chatId) return {}
    switch (event.type) {
      case 'item':
        return { chat: { ...chat, items: upsert(chat.items, event.item) } }
      case 'remove-item':
        return { chat: { ...chat, items: chat.items.filter((item) => item.id !== event.itemId) } }
      case 'delta':
        return { chat: { ...chat, items: chat.items.map((item) => (item.id === event.itemId ? append(item, event) : item)) } }
      case 'todos':
        return { chat: { ...chat, todos: event.todos } }
      case 'changes':
        return { changeCount: event.count }
    }
  })
}

function upsert(items: ChatItem[], item: ChatItem): ChatItem[] {
  const index = items.findIndex((other) => other.id === item.id)
  return index === -1 ? [...items, item] : items.with(index, item)
}

function append(item: ChatItem, event: Extract<AgentEvent, { type: 'delta' }>): ChatItem {
  if (item.kind === 'assistant' && event.field !== 'output') return { ...item, [event.field]: item[event.field] + event.text }
  if (item.kind === 'tool' && event.field === 'output') return { ...item, output: item.output + event.text }
  return item
}

// ---- Actions ------------------------------------------------------------------------------------

export async function loadModels(refresh = false): Promise<void> {
  set((state) => ({ models: { ...state.models, status: 'loading', error: null } }))
  try {
    const { models, recommended } = await api('models:list', { refresh })
    set({ models: { status: 'ready', models, recommended, error: null } })
  } catch (error) {
    set((state) => ({ models: { ...state.models, status: 'error', error: messageOf(error) } }))
  }
}

export async function saveKey(key: string): Promise<void> {
  set({ key: await api('key:set', { key }) })
  await loadModels(true)
}

export async function clearKey(): Promise<void> {
  set({ key: await api('key:clear'), models: { status: 'idle', models: [], recommended: null, error: null } })
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  const settings = await api('settings:update', patch)
  set((state) => ({
    settings,
    draft: patch.defaultMode && !state.chat ? { ...state.draft, mode: patch.defaultMode } : state.draft
  }))
}

function resetView(): Partial<AppState> {
  return { chat: null, chatLoading: false, changeCount: 0, openDiff: null, draft: { model: null, mode: get().settings.defaultMode } }
}

export async function pickProject(): Promise<void> {
  const project = await attempt(() => api('projects:pick'))
  if (!project) return
  set({ ...resetView(), projects: await api('projects:list'), projectPath: project.path, openFile: null })
}

export async function selectProject(path: string): Promise<void> {
  if (path === get().projectPath) return newChat()
  const project = await attempt(() => api('projects:open', { path }))
  if (project) set({ ...resetView(), projects: await api('projects:list'), projectPath: path, openFile: null })
}

export async function removeProject(path: string): Promise<void> {
  await attempt(() => api('projects:remove', { path }))
  const projects = await api('projects:list')
  if (get().projectPath !== path) return set({ projects })
  set({ ...resetView(), projects, projectPath: projects.find((project) => project.exists)?.path ?? null, openFile: null })
}

export function newChat(): void {
  set(resetView())
  focusComposer()
}

export async function openChat(id: string): Promise<void> {
  if (get().chat?.id === id) return
  set({ chatLoading: true, openDiff: null })
  const result = await attempt(() => Promise.all([api('chats:get', { chatId: id }), api('agent:state', { chatId: id })]))
  if (!result) return set({ chatLoading: false })
  const [chat, { run, usage }] = result
  set((state) => ({
    chat,
    chatLoading: false,
    projectPath: chat.projectPath,
    openFile: chat.projectPath === state.projectPath ? state.openFile : null,
    changeCount: Object.keys(chat.baselines).length,
    runs: { ...state.runs, [id]: run },
    usage: usage ? { ...state.usage, [id]: usage } : state.usage
  }))
  focusComposer()
}

export async function deleteChat(id: string): Promise<void> {
  await attempt(async () => {
    await api('chats:delete', { chatId: id })
    set((state) => ({ chats: state.chats.filter((chat) => chat.id !== id), ...(state.chat?.id === id ? resetView() : {}) }))
  })
}

export async function renameChat(id: string, title: string): Promise<void> {
  if (title.trim()) await attempt(() => api('chats:update', { chatId: id, title }))
}

export async function setModel(model: string): Promise<void> {
  const { chat } = get()
  if (!chat) return set((state) => ({ draft: { ...state.draft, model } }))
  set({ chat: { ...chat, model } })
  await attempt(() => api('chats:update', { chatId: chat.id, model }))
}

export async function setMode(mode: PermissionMode): Promise<void> {
  const { chat } = get()
  if (!chat) return set((state) => ({ draft: { ...state.draft, mode } }))
  set({ chat: { ...chat, mode } })
  await attempt(() => api('chats:update', { chatId: chat.id, mode }))
}

const MODES: PermissionMode[] = ['ask', 'edits', 'full']
export function cycleMode(): void {
  const { chat, draft } = get()
  const current = chat?.mode ?? draft.mode
  void setMode(MODES[(MODES.indexOf(current) + 1) % MODES.length] ?? 'ask')
}

/** Returns false when the message was not accepted, so the composer can keep the text. */
export async function sendMessage(text: string): Promise<boolean> {
  const { projectPath, draft } = get()
  let { chat } = get()
  if (!projectPath) return false
  const sent = await attempt(async () => {
    if (!chat) {
      const created = await api('chats:create', { projectPath })
      const patch = { ...(draft.model ? { model: draft.model } : {}), mode: draft.mode }
      chat = await api('chats:update', { chatId: created.id, ...patch })
      set({ chat, changeCount: 0 })
    }
    await api('agent:send', { chatId: chat.id, text })
    return true
  })
  return sent ?? false
}

export async function stopRun(): Promise<void> {
  const { chat } = get()
  if (chat) await attempt(() => api('agent:stop', { chatId: chat.id }))
}

export async function continueRun(): Promise<void> {
  const { chat } = get()
  if (chat) await attempt(() => api('agent:continue', { chatId: chat.id }))
}

export async function answerApproval(approvalId: string, decision: 'once' | 'remember' | 'deny'): Promise<void> {
  await attempt(() => api('agent:approve', { approvalId, decision }))
}

export function showPanel(tab: PanelTab, extra: Partial<Pick<AppState, 'openFile' | 'openDiff'>> = {}): void {
  localStorage.setItem('panelOpen', 'true')
  set({ panelOpen: true, panelTab: tab, ...extra })
}
export function togglePanel(tab?: PanelTab): void {
  const { panelOpen, panelTab } = get()
  const open = tab && tab !== panelTab ? true : !panelOpen
  localStorage.setItem('panelOpen', String(open))
  set({ panelOpen: open, panelTab: tab ?? panelTab })
}
export const toggleSidebar = (): void => set((state) => ({ sidebarOpen: !state.sidebarOpen }))
export const openSettings = (settingsTab: SettingsTab = 'groq', connecting: ServiceId | null = null): void =>
  set({ settingsTab, connecting, paletteOpen: false })
export const closeSettings = (): void => set({ settingsTab: null })
export const setPalette = (paletteOpen: boolean): void => set({ paletteOpen })
export const skipSetup = (): void => set({ setupSkipped: true })

export function focusComposer(): void {
  requestAnimationFrame(() => document.getElementById('composer')?.focus())
}
