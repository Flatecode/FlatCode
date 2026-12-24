import type { AgentEvent, McpServerView, ProcessEvent, TerminalEvent } from '@shared/types'
import { Agent } from './agent/agent'
import { GroqClient, type FetchLike } from './groq/client'
import { ModelService } from './groq/model-service'
import { McpManager } from './mcp/manager'
import { SecretStore, type Encryptor } from './secrets'
import { Store } from './store'
import { ProcessManager } from './terminal/processes'
import { TerminalManager } from './terminal/pty'
import { resolveShell } from './terminal/shells'
import { commandTools } from './tools/commands'
import { fileTools } from './tools/files'
import { searchTools } from './tools/search'
import { todoTools } from './tools/todos'
import { webTools } from './tools/web'
import { WebSearcher } from './web/search'

export interface ServiceOptions {
  dataDir: string
  version: string
  encryptor: Encryptor
  fetch: FetchLike
  groqBaseUrl?: string
  builtInKey?: string | null
  setTitleBar: (dark: boolean) => void
  emit: {
    agent: (event: AgentEvent) => void
    terminal: (event: TerminalEvent) => void
    processes: (event: ProcessEvent) => void
    mcp: (servers: McpServerView[]) => void
    files: (projectPath: string) => void
  }
}

export type Services = Awaited<ReturnType<typeof createServices>>

/** Wires everything together. Nothing in here depends on Electron. */
export async function createServices(options: ServiceOptions) {
  const store = new Store(options.dataDir)
  const secrets = new SecretStore(options.dataDir, options.encryptor, options.builtInKey)
  await Promise.all([store.load(), secrets.load()])

  const groq = new GroqClient(() => secrets.getGroqKey(), options.fetch, options.groqBaseUrl)
  const models = new ModelService(groq, () => store.getSettings().defaultModel)
  const processes = new ProcessManager(options.emit.processes)
  const terminals = new TerminalManager(options.emit.terminal)
  const mcp = new McpManager(options.dataDir, secrets, options.fetch, options.version, options.emit.mcp)
  const searcher = new WebSearcher(options.fetch, groq, () => models.browserSearchModel())

  const builtIn = [
    ...fileTools,
    ...searchTools,
    ...commandTools(processes),
    ...webTools(searcher, options.fetch),
    ...todoTools
  ]
  const agent = new Agent({
    groq,
    getChat: (id) => store.getChat(id),
    saveChat: (chat) => store.saveChat(chat),
    saveChatSoon: (chat) => store.saveChatSoon(chat),
    getSettings: () => store.getSettings(),
    resolveModel: (id) => models.resolve(id),
    getTools: () => [...builtIn, ...mcp.tools()],
    getServices: () => mcp.services(),
    reviveServices: () => mcp.reviveServices(),
    shellLabel: () => resolveShell(store.getSettings().shell).label,
    emit: options.emit.agent,
    onFilesChanged: options.emit.files
  })
  await mcp.load()

  return {
    store,
    secrets,
    models,
    processes,
    terminals,
    mcp,
    agent,
    setTitleBar: options.setTitleBar,
    /** Throws a GroqError when Groq does not accept the key. */
    verifyKey: async (key: string): Promise<void> => {
      await new GroqClient(async () => key, options.fetch, options.groqBaseUrl).listModels()
    },
    shutdown: async (): Promise<void> => {
      await agent.stopAll()
      terminals.killAll()
      await Promise.all([processes.stopAll(), mcp.closeAll()])
      await store.flush()
    }
  }
}
