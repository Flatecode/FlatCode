import { existsSync, promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { settingsSchema } from '@shared/ipc'
import {
  DEFAULT_SETTINGS,
  type Chat,
  type ChatSummary,
  type PermissionMode,
  type Project,
  type Settings
} from '@shared/types'
import { logError, newId, readJson, writeFileAtomic } from './util'

const projectRecord = z.object({ path: z.string(), lastOpenedAt: z.number() })

/** Settings, projects and chats, stored as JSON under the app's user-data folder. */
export class Store {
  private settings: Settings = { ...DEFAULT_SETTINGS }
  private projects: z.infer<typeof projectRecord>[] = []
  private readonly chats = new Map<string, Chat>()
  private readonly summaries = new Map<string, ChatSummary>()
  private readonly pendingSaves = new Map<string, NodeJS.Timeout>()

  constructor(private readonly dir: string) {}

  async load(): Promise<void> {
    const rawSettings = await readJson(join(this.dir, 'settings.json'))
    if (rawSettings && typeof rawSettings === 'object') {
      // Validate field by field so one bad value does not reset everything.
      for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
        const parsed = settingsSchema.partial().safeParse({ [key]: (rawSettings as Record<string, unknown>)[key] })
        if (parsed.success && parsed.data[key] !== undefined) Object.assign(this.settings, parsed.data)
      }
    }
    const parsedProjects = z.array(projectRecord).safeParse(await readJson(join(this.dir, 'projects.json')))
    if (parsedProjects.success) this.projects = parsedProjects.data
    await this.loadSummaries()
  }

  private async loadSummaries(): Promise<void> {
    const dir = join(this.dir, 'chats')
    const names = await fs.readdir(dir).catch(() => [] as string[])
    await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .map(async (name) => {
          const chat = (await readJson(join(dir, name)).catch(() => undefined)) as Chat | undefined
          if (chat && typeof chat.id === 'string' && Array.isArray(chat.items)) {
            this.summaries.set(chat.id, summarize(chat))
          }
        })
    )
  }

  getSettings(): Settings {
    return this.settings
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    this.settings = { ...this.settings, ...patch }
    await writeFileAtomic(join(this.dir, 'settings.json'), JSON.stringify(this.settings, null, 2))
    return this.settings
  }

  listProjects(): Project[] {
    return this.projects
      .map((p) => ({ ...p, name: basename(p.path) || p.path, exists: existsSync(p.path) }))
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
  }

  hasProject(path: string): boolean {
    return this.projects.some((p) => p.path === path)
  }

  async touchProject(path: string): Promise<Project> {
    const existing = this.projects.find((p) => p.path === path)
    if (existing) existing.lastOpenedAt = Date.now()
    else this.projects.push({ path, lastOpenedAt: Date.now() })
    await this.saveProjects()
    return { path, name: basename(path) || path, lastOpenedAt: Date.now(), exists: existsSync(path) }
  }

  async removeProject(path: string): Promise<void> {
    this.projects = this.projects.filter((p) => p.path !== path)
    await this.saveProjects()
  }

  private saveProjects(): Promise<void> {
    return writeFileAtomic(join(this.dir, 'projects.json'), JSON.stringify(this.projects, null, 2))
  }

  listChats(): ChatSummary[] {
    return [...this.summaries.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async createChat(projectPath: string, model: string | null, mode: PermissionMode): Promise<Chat> {
    const now = Date.now()
    const chat: Chat = {
      id: newId('c'),
      projectPath,
      title: 'New chat',
      createdAt: now,
      updatedAt: now,
      model,
      mode,
      items: [],
      todos: [],
      summary: null,
      baselines: {}
    }
    this.chats.set(chat.id, chat)
    await this.saveChat(chat)
    return chat
  }

  async getChat(id: string): Promise<Chat> {
    const cached = this.chats.get(id)
    if (cached) return cached
    const chat = (await readJson(this.chatPath(id))) as Chat | undefined
    if (!chat || chat.id !== id) throw new Error('This chat could not be found.')
    // Anything still marked as in progress was cut off when the app closed.
    for (const item of chat.items) {
      if (item.kind === 'assistant') delete item.streaming
      if (item.kind === 'tool' && ['pending', 'awaiting', 'running'].includes(item.status)) {
        item.status = 'cancelled'
        item.output ||= 'Cancelled: FlatCode was closed before this finished.'
        delete item.approval
      }
    }
    this.chats.set(id, chat)
    return chat
  }

  summary(chat: Chat): ChatSummary {
    return summarize(chat)
  }

  async saveChat(chat: Chat): Promise<void> {
    clearTimeout(this.pendingSaves.get(chat.id))
    this.pendingSaves.delete(chat.id)
    if (this.chats.get(chat.id) !== chat) return
    this.summaries.set(chat.id, summarize(chat))
    await writeFileAtomic(this.chatPath(chat.id), JSON.stringify(chat))
  }

  /** Coalesces the many small updates of a streaming run into one write. */
  saveChatSoon(chat: Chat): void {
    if (this.pendingSaves.has(chat.id)) return
    this.pendingSaves.set(
      chat.id,
      setTimeout(() => {
        this.saveChat(chat).catch((error: unknown) => logError('saving chat', error))
      }, 800)
    )
  }

  async deleteChat(id: string): Promise<void> {
    clearTimeout(this.pendingSaves.get(id))
    this.pendingSaves.delete(id)
    this.chats.delete(id)
    this.summaries.delete(id)
    await fs.rm(this.chatPath(id), { force: true })
  }

  async flush(): Promise<void> {
    await Promise.all(
      [...this.pendingSaves.keys()].map((id) => {
        const chat = this.chats.get(id)
        return chat ? this.saveChat(chat) : undefined
      })
    )
  }

  private chatPath(id: string): string {
    return join(this.dir, 'chats', `${id}.json`)
  }
}

function summarize(chat: Chat): ChatSummary {
  const { id, projectPath, title, createdAt, updatedAt } = chat
  return { id, projectPath, title, createdAt, updatedAt }
}
