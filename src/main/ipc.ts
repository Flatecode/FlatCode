import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { INVOKE_CHANNELS, type EventChannel, type InvokeChannel } from '@shared/channels'
import { ipcInputs, type IpcEvents, type IpcOutputs, type IpcParsed, type IpcResult } from '@shared/ipc'
import type { Chat } from '@shared/types'
import { acceptChange, listChanges, rejectChange } from './changes'
import { explainGroqError, GroqError } from './groq/errors'
import type { Services } from './services'
import { resolvePath } from './tools/paths'
import { decodeText } from './tools/text-file'
import { errorMessage, logError } from './util'

type Handlers = { [C in InvokeChannel]: (input: IpcParsed<C>) => IpcOutputs[C] | Promise<IpcOutputs[C]> }

const MAX_VIEW_BYTES = 2 * 1024 * 1024
/** Shown last and collapsed in the tree because they are huge; .git is left out entirely. */
const HIDDEN = new Set(['.git', '.DS_Store'])

export function sendEvent<C extends EventChannel>(window: BrowserWindow | null, channel: C, payload: IpcEvents[C]): void {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
}

export function registerIpc(
  services: Services,
  getWindow: () => BrowserWindow | null,
  isTrustedUrl: (url: string) => boolean
): void {
  const handlers = createHandlers(services, getWindow)
  for (const channel of INVOKE_CHANNELS) {
    ipcMain.handle(channel, async (event, raw: unknown): Promise<IpcResult<unknown>> => {
      if (!isTrustedSender(event, getWindow(), isTrustedUrl)) return { ok: false, error: 'Request refused.' }
      const parsed = ipcInputs[channel].safeParse(raw)
      if (!parsed.success) return { ok: false, error: parsed.error.issues.map((issue) => issue.message).join('\n') }
      try {
        const handler = handlers[channel] as (input: unknown) => unknown
        return { ok: true, value: await handler(parsed.data) }
      } catch (error) {
        if (error instanceof GroqError) return { ok: false, error: explainGroqError(error, 'this model') }
        logError(channel, error)
        return { ok: false, error: errorMessage(error) }
      }
    })
  }
}

function isTrustedSender(event: IpcMainInvokeEvent, window: BrowserWindow | null, isTrustedUrl: (url: string) => boolean): boolean {
  const frame = event.senderFrame
  return Boolean(
    frame && window && event.sender === window.webContents && frame === window.webContents.mainFrame && isTrustedUrl(frame.url)
  )
}

function createHandlers(services: Services, getWindow: () => BrowserWindow | null): Handlers {
  const { store, secrets, models, agent, terminals, processes, mcp } = services

  /** The renderer may only touch folders the user picked in the system dialog. */
  const requireProject = (path: string): string => {
    if (!store.hasProject(path)) throw new Error('This folder has not been opened as a project.')
    return path
  }
  const projectFile = async (projectPath: string, path: string): Promise<{ abs: string; shown: string }> => {
    const resolved = await resolvePath(requireProject(projectPath), path)
    if (!resolved.inside) throw new Error('That path is outside the project folder.')
    return resolved
  }
  const changesUpdated = async (chat: Chat): Promise<void> => {
    await store.saveChat(chat)
    sendEvent(getWindow(), 'agent:event', {
      type: 'changes',
      chatId: chat.id,
      count: Object.keys(chat.baselines).length
    })
    sendEvent(getWindow(), 'files:changed', { projectPath: chat.projectPath })
  }

  return {
    'app:info': async () => ({
      version: app.getVersion(),
      platform: process.platform,
      encryptionAvailable: await secrets.encryptionAvailable()
    }),
    'app:open-external': ({ url }) => shell.openExternal(url),
    'app:set-title-bar': ({ dark }) => {
      services.setTitleBar(dark)
    },

    'settings:get': () => store.getSettings(),
    'settings:update': (patch) => store.updateSettings(patch),

    'key:status': () => secrets.keyStatus(),
    'key:set': async ({ key }) => {
      await services.verifyKey(key).catch((error: unknown) => {
        if (error instanceof GroqError && error.status === 401) {
          throw new Error('Groq rejected this key. Check that you copied all of it.', { cause: error })
        }
        throw error
      })
      await secrets.setGroqKey(key)
      models.clear()
      return secrets.keyStatus()
    },
    'key:clear': async () => {
      await secrets.clearGroqKey()
      models.clear()
      return secrets.keyStatus()
    },
    'models:list': ({ refresh }) => models.list(refresh),

    'projects:list': () => store.listProjects(),
    'projects:pick': async () => {
      const window = getWindow()
      if (!window) return null
      const result = await dialog.showOpenDialog(window, {
        title: 'Open project folder',
        properties: ['openDirectory', 'createDirectory']
      })
      const path = result.filePaths[0]
      return result.canceled || !path ? null : store.touchProject(path)
    },
    'projects:open': async ({ path }) => {
      requireProject(path)
      const stat = await fs.stat(path).catch(() => null)
      if (!stat?.isDirectory()) throw new Error('This folder no longer exists.')
      return store.touchProject(path)
    },
    'projects:remove': ({ path }) => store.removeProject(path),

    'files:list': async ({ projectPath, path }) => {
      const { abs, shown } = await projectFile(projectPath, path)
      const entries = await fs.readdir(abs, { withFileTypes: true })
      return entries
        .filter((entry) => !HIDDEN.has(entry.name))
        .map((entry) => ({
          name: entry.name,
          path: shown === '.' ? entry.name : `${shown}/${entry.name}`,
          dir: entry.isDirectory()
        }))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
    },
    'files:read': async ({ projectPath, path }) => {
      const { abs, shown } = await projectFile(projectPath, path)
      const stat = await fs.stat(abs)
      if (stat.size > MAX_VIEW_BYTES) {
        return { kind: 'unsupported', path: shown, reason: 'This file is larger than 2 MB.' }
      }
      const file = decodeText(await fs.readFile(abs))
      return file
        ? { kind: 'text', path: shown, text: file.text }
        : { kind: 'unsupported', path: shown, reason: 'This is not a text file.' }
    },

    'chats:list': () => store.listChats(),
    'chats:create': ({ projectPath }) => {
      const settings = store.getSettings()
      return store.createChat(requireProject(projectPath), settings.defaultModel, settings.defaultMode)
    },
    'chats:get': ({ chatId }) => store.getChat(chatId),
    'chats:update': async ({ chatId, ...patch }) => {
      const chat = await store.getChat(chatId)
      if (patch.model !== undefined) chat.model = patch.model
      if (patch.mode !== undefined) chat.mode = patch.mode
      if (patch.title !== undefined) chat.title = patch.title
      await store.saveChat(chat)
      sendEvent(getWindow(), 'agent:event', { type: 'chat-meta', chat: store.summary(chat) })
      return chat
    },
    'chats:delete': async ({ chatId }) => {
      await agent.stop(chatId)
      agent.forget(chatId)
      await store.deleteChat(chatId)
    },

    'agent:send': async ({ chatId, text }) => {
      const chat = await store.getChat(chatId)
      requireProject(chat.projectPath)
      if (!(await fs.stat(chat.projectPath).catch(() => null))) throw new Error('This project folder no longer exists.')
      await agent.send(chatId, text)
    },
    'agent:continue': ({ chatId }) => agent.continue(chatId),
    'agent:stop': ({ chatId }) => agent.stop(chatId),
    'agent:approve': ({ approvalId, decision }) => agent.approve(approvalId, decision),
    'agent:state': ({ chatId }) => agent.state(chatId),

    'changes:list': async ({ chatId }) => listChanges(await store.getChat(chatId)),
    'changes:accept': async ({ chatId, path }) => {
      const chat = await store.getChat(chatId)
      acceptChange(chat, path)
      await changesUpdated(chat)
    },
    'changes:reject': async ({ chatId, path, force }) => {
      const chat = await store.getChat(chatId)
      const result = await rejectChange(chat, path, force)
      if (!result.conflict) await changesUpdated(chat)
      return result
    },

    'terminal:create': ({ projectPath, cols, rows }) =>
      terminals.create(join(requireProject(projectPath)), cols, rows, store.getSettings().shell),
    'terminal:write': ({ id, data }) => terminals.write(id, data),
    'terminal:resize': ({ id, cols, rows }) => terminals.resize(id, cols, rows),
    'terminal:kill': ({ id }) => terminals.kill(id),
    'processes:list': () => processes.list(),
    'processes:output': ({ id }) => ({ text: processes.output(id) }),
    'processes:stop': async ({ id }) => {
      await processes.stop(id)
    },

    'mcp:list': () => mcp.list(),
    'mcp:save': ({ id, server }) => mcp.save(id, server),
    'mcp:remove': ({ id }) => mcp.remove(id),
    'mcp:set-enabled': ({ id, enabled }) => mcp.setEnabled(id, enabled),
    'mcp:reconnect': ({ id }) => mcp.reconnect(id),
    'mcp:test': ({ id, server }) => mcp.test(id, server),
    'mcp:connect-service': (request) => mcp.connectService(request)
  }
}
