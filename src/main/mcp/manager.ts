import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { z } from 'zod'
import { mcpServerInput } from '@shared/ipc'
import {
  MCP_MAX_ENABLED,
  serviceOf,
  type ConnectRequest,
  type ConnectResult,
  type McpSecretEntry,
  type McpServerInput,
  type McpServerView,
  type McpStatus,
  type McpTestResult,
  type McpToolInfo,
  type ServiceId
} from '@shared/types'
import type { FetchLike } from '../groq/client'
import type { SecretStore } from '../secrets'
import { childEnv, windowsCommandExists } from '../terminal/shells'
import { describeService, GITHUB } from './services'
import { ToolInputError, type Tool } from '../tools/types'
import { wrapUntrusted } from '../tools/untrusted'
import { errorMessage, logError, newId, readJson, sleep, truncateMiddle, writeFileAtomic } from '../util'

const CONNECT_TIMEOUT_MS = 60_000
const CALL_TIMEOUT_MS = 300_000
const REVIVE_WAIT_MS = 8_000

/** On disk, secret values are always null; the real ones live encrypted in the SecretStore. */
const savedServer = mcpServerInput.extend({ id: z.string() })
type SavedServer = z.infer<typeof savedServer>

interface RemoteTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

interface Connection {
  status: McpStatus
  error: string | null
  client: Client | null
  tools: RemoteTool[]
  /** Bumped on every connect or disconnect, so late results of an old attempt are ignored. */
  generation: number
}

export interface ServiceState {
  service: ServiceId
  /** What the names of its tools start with. */
  prefix: string
  connected: boolean
}

export class McpLimitError extends Error {
  constructor() {
    super(`You can have up to ${MCP_MAX_ENABLED} connectors turned on. Turn one off first.`)
  }
}

export class McpManager {
  private servers: SavedServer[] = []
  private readonly connections = new Map<string, Connection>()
  private readonly file: string

  constructor(
    dir: string,
    private readonly secrets: SecretStore,
    private readonly fetchFn: FetchLike,
    private readonly version: string,
    private readonly onChange: (servers: McpServerView[]) => void
  ) {
    this.file = join(dir, 'connectors.json')
  }

  async load(): Promise<void> {
    const raw = await readJson(this.file)
    const entries = Array.isArray(raw) ? raw : []
    this.servers = entries.flatMap((entry) => {
      const parsed = savedServer.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
    // A hand-edited file must not get around the limit.
    let enabled = 0
    for (const server of this.servers) {
      if (server.enabled && ++enabled > MCP_MAX_ENABLED) server.enabled = false
    }
    for (const server of this.servers) if (server.enabled) void this.connect(server.id)
  }

  list(): McpServerView[] {
    return this.servers.map((server) => this.view(server))
  }

  async save(id: string | null, input: McpServerInput): Promise<McpServerView> {
    const existing = id ? this.servers.find((server) => server.id === id) : undefined
    if (id && !existing) throw new Error('This connector no longer exists.')
    if (this.servers.some((server) => server.id !== id && slug(server.name) === slug(input.name))) {
      throw new Error(`There is already a connector named ${input.name}.`)
    }
    // Checked and reserved in the same tick, so parallel calls cannot slip past the limit.
    if (input.enabled && !existing?.enabled) this.requireFreeSlot()
    const serverId = existing?.id ?? newId('m')
    const saved: SavedServer = { ...withoutSecrets(input), id: serverId }
    if (existing) this.servers[this.servers.indexOf(existing)] = saved
    else this.servers.push(saved)

    await this.secrets.setMcp(serverId, await this.mergeSecrets(existing ? serverId : null, input))
    await this.persist()
    if (saved.enabled) await this.connect(serverId)
    else await this.disconnect(serverId)
    return this.view(saved)
  }

  async setEnabled(id: string, enabled: boolean): Promise<McpServerView> {
    const server = this.require(id)
    if (enabled && !server.enabled) this.requireFreeSlot()
    server.enabled = enabled
    await this.persist()
    if (enabled) await this.connect(id)
    else await this.disconnect(id)
    return this.view(server)
  }

  async reconnect(id: string): Promise<McpServerView> {
    const server = this.require(id)
    if (!server.enabled) throw new Error('Turn this connector on first.')
    await this.connect(id)
    return this.view(server)
  }

  async remove(id: string): Promise<void> {
    this.servers = this.servers.filter((server) => server.id !== id)
    await this.disconnect(id)
    this.connections.delete(id)
    await this.secrets.removeMcp(id)
    await this.persist()
    this.changed()
  }

  /** Tries a configuration without saving it or touching the live connection. */
  async test(id: string | null, input: McpServerInput): Promise<McpTestResult> {
    let client: Client | null = null
    try {
      const opened = await this.open(input, await this.mergeSecrets(id, input))
      client = opened.client
      return { ok: true, tools: opened.tools.map(toolInfo) }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    } finally {
      await client?.close().catch(() => undefined)
    }
  }

  /** One-click setup. Connecting again replaces the old details, such as an expired token. */
  async connectService(request: ConnectRequest, github = GITHUB): Promise<ConnectResult> {
    const { input, account, hint } = await describeService(request, this.fetchFn, github)
    const target = ({ transport }: McpServerInput): string => (transport.type === 'http' ? transport.url : transport.command)
    const existing = this.servers.find((server) => target(server) === target(input))
    if (!existing?.enabled) this.requireFreeSlot()
    const result = await this.test(null, input)
    if (!result.ok) throw new Error(hint ? `${result.error}\n${hint}` : result.error)
    if (result.tools.length === 0) throw new Error(`It connected but offers no tools.${hint ? ` ${hint}` : ''}`)
    const server = await this.save(existing?.id ?? null, existing ? { ...input, name: existing.name } : input)
    return { server, account }
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.servers.map((server) => this.disconnect(server.id)))
  }

  /**
   * Called before the agent starts. Studio is often opened after FlatCode, so services that are on
   * but not connected get another try. A slow one is not waited for long.
   */
  async reviveServices(): Promise<void> {
    const waiting = this.servers.filter((server) => {
      const { status } = this.connection(server.id)
      return server.enabled && serviceOf(server.transport) !== null && (status === 'error' || status === 'connecting')
    })
    if (waiting.length === 0) return
    const settled = async ({ id }: SavedServer): Promise<void> => {
      if (this.connection(id).status === 'error') return this.connect(id)
      while (this.connection(id).status === 'connecting') await sleep(50)
    }
    await Promise.race([Promise.all(waiting.map(settled)), sleep(REVIVE_WAIT_MS)])
  }

  /** The known services that are turned on, for the agent's instructions. */
  services(): ServiceState[] {
    return this.servers.flatMap((server) => {
      const service = serviceOf(server.transport)
      if (!service || !server.enabled) return []
      const { status, tools } = this.connection(server.id)
      return [{ service, prefix: toolPrefix(server.name), connected: status === 'connected' && tools.length > 0 }]
    })
  }

  /** Tools of all connected servers, in the same shape as the built-in ones. */
  tools(): Tool[] {
    const used = new Set<string>()
    return this.servers.flatMap((server) => {
      const connection = this.connections.get(server.id)
      if (connection?.status !== 'connected') return []
      return connection.tools.map((tool) => this.toAgentTool(server, tool, uniqueName(server.name, tool.name, used)))
    })
  }

  private toAgentTool(server: SavedServer, remote: RemoteTool, name: string): Tool {
    return {
      name,
      description: truncateMiddle(`[${server.name}] ${remote.description ?? remote.name}`, 1000),
      parameters: normalizeSchema(remote.inputSchema),
      prepare: async (args, ctx) => {
        if (typeof args !== 'object' || args === null || Array.isArray(args)) {
          throw new ToolInputError('The arguments must be a JSON object.')
        }
        return {
          title: `${server.name}: ${remote.name}`,
          display: { type: 'text' },
          permission: {
            kind: 'mcp',
            reason: `The agent wants to use ${remote.name} from the ${server.name} connector with:\n${JSON.stringify(args, null, 2)}`,
            remember: { key: `mcp:${server.id}:${remote.name}`, label: `Allow ${remote.name} in this chat` }
          },
          execute: async () => {
            // Looked up again because the connection may have changed while waiting for approval.
            const client = this.connections.get(server.id)?.client
            if (!client) throw new ToolInputError(`The ${server.name} connector is not connected.`)
            const result = await client.callTool(
              { name: remote.name, arguments: args as Record<string, unknown> },
              undefined,
              { signal: ctx.signal, timeout: CALL_TIMEOUT_MS, resetTimeoutOnProgress: true }
            )
            const text = truncateMiddle(contentToText(result.content, result.structuredContent), ctx.maxOutputChars)
            return { text: wrapUntrusted(`connector ${server.name}`, text), isError: result.isError === true }
          }
        }
      }
    }
  }

  private async connect(id: string): Promise<void> {
    await this.disconnect(id, false)
    const server = this.require(id)
    const connection = this.connection(id)
    const generation = ++connection.generation
    Object.assign(connection, { status: 'connecting', error: null, tools: [] })
    this.changed()
    try {
      const { client, tools } = await this.open(server, await this.secrets.getMcp(id), (changed) => {
        if (connection.generation !== generation || connection.status !== 'connected') return
        connection.tools = changed
        this.changed()
      })
      if (connection.generation !== generation) {
        await client.close()
        return
      }
      Object.assign(connection, { status: 'connected', client, tools })
      client.onclose = () => {
        if (connection.generation !== generation) return
        Object.assign(connection, { status: 'error', error: 'The server closed the connection.', client: null, tools: [] })
        this.changed()
      }
    } catch (error) {
      if (connection.generation !== generation) return
      Object.assign(connection, { status: 'error', error: errorMessage(error), client: null })
    }
    this.changed()
  }

  private async disconnect(id: string, announce = true): Promise<void> {
    const connection = this.connection(id)
    connection.generation++
    const { client } = connection
    Object.assign(connection, { status: 'off', error: null, client: null, tools: [] })
    if (announce) this.changed()
    await client?.close().catch((error: unknown) => logError('closing connector', error))
  }

  private async open(
    input: McpServerInput,
    secrets: Record<string, string>,
    onTools?: (tools: RemoteTool[]) => void
  ): Promise<{ client: Client; tools: RemoteTool[] }> {
    const client: Client = new Client(
      { name: 'FlatCode', version: this.version },
      {
        // Servers such as Studio's can gain or lose tools while they run.
        listChanged: {
          tools: {
            autoRefresh: false,
            onChanged: () => {
              if (onTools) listTools(client).then(onTools, (error: unknown) => logError('listing connector tools', error))
            }
          }
        }
      }
    )
    let stderr = ''
    let transport: Transport
    if (input.transport.type === 'stdio') {
      // There a missing command is reported by cmd.exe, in the system's language, not as an error here.
      if (process.platform === 'win32' && !windowsCommandExists(input.transport.command)) throw new Error(NOT_FOUND)
      const stdio = new StdioClientTransport({
        command: input.transport.command,
        args: input.transport.args,
        env: childEnv(secrets),
        stderr: 'pipe'
      })
      stdio.stderr?.on('data', (data: Buffer) => (stderr = (stderr + data.toString('utf8')).slice(-2000)))
      transport = stdio
    } else {
      transport = new StreamableHTTPClientTransport(new URL(input.transport.url), {
        requestInit: { headers: secrets },
        fetch: (url, init) => this.fetchFn(String(url), init)
      })
    }
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS })
      return { client, tools: await listTools(client) }
    } catch (error) {
      await client.close().catch(() => undefined)
      const detail = stderr.trim() ? `\n${stderr.trim()}` : ''
      throw new Error(`${friendly(error)}${detail}`, { cause: error })
    }
  }

  /** New values win; null keeps what is stored; names no longer listed are dropped. */
  private async mergeSecrets(id: string | null, input: McpServerInput): Promise<Record<string, string>> {
    const stored = id ? await this.secrets.getMcp(id) : {}
    const merged: Record<string, string> = {}
    for (const { name, value } of secretEntries(input)) merged[name] = value ?? stored[name] ?? ''
    return merged
  }

  private requireFreeSlot(): void {
    if (this.servers.filter((server) => server.enabled).length >= MCP_MAX_ENABLED) throw new McpLimitError()
  }

  private require(id: string): SavedServer {
    const server = this.servers.find((entry) => entry.id === id)
    if (!server) throw new Error('This connector no longer exists.')
    return server
  }

  private connection(id: string): Connection {
    const existing = this.connections.get(id)
    if (existing) return existing
    const created: Connection = { status: 'off', error: null, client: null, tools: [], generation: 0 }
    this.connections.set(id, created)
    return created
  }

  private view(server: SavedServer): McpServerView {
    const { status, error, tools } = this.connection(server.id)
    return { ...withoutSecrets(server), id: server.id, status, error, tools: tools.map(toolInfo) }
  }

  private persist(): Promise<void> {
    return writeFileAtomic(this.file, JSON.stringify(this.servers, null, 2))
  }

  private changed(): void {
    this.onChange(this.list())
  }
}

async function listTools(client: Client): Promise<RemoteTool[]> {
  const tools: RemoteTool[] = []
  if (!client.getServerCapabilities()?.tools) return tools
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor ? { cursor } : {}, { timeout: CONNECT_TIMEOUT_MS })
    tools.push(...page.tools)
    cursor = page.nextCursor
  } while (cursor && tools.length < 1000)
  return tools
}

function secretEntries(input: McpServerInput): McpSecretEntry[] {
  return input.transport.type === 'stdio' ? input.transport.env : input.transport.headers
}

function withoutSecrets(input: McpServerInput): McpServerInput {
  const blank = (entries: McpSecretEntry[]): McpSecretEntry[] => entries.map(({ name }) => ({ name, value: null }))
  const { name, enabled, transport } = input
  return {
    name,
    enabled,
    transport:
      transport.type === 'stdio'
        ? { ...transport, env: blank(transport.env) }
        : { ...transport, headers: blank(transport.headers) }
  }
}

function toolInfo(tool: RemoteTool): McpToolInfo {
  return { name: tool.name, description: tool.description ?? '' }
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'server'
}

function toolPrefix(server: string): string {
  return `mcp__${slug(server).slice(0, 20)}__`
}

/** Groq allows letters, digits, _ and - in tool names, up to 64 characters. */
export function uniqueName(server: string, tool: string, used: Set<string>): string {
  const base = `${toolPrefix(server)}${tool.replace(/[^a-zA-Z0-9_-]+/g, '_')}`.slice(0, 64)
  let name = base
  for (let n = 2; used.has(name); n++) name = `${base.slice(0, 60)}_${n}`
  used.add(name)
  return name
}

function normalizeSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _schema, ...rest } = schema
  return { ...rest, type: 'object', properties: rest.properties ?? {} }
}

function contentToText(content: unknown, structured: unknown): string {
  const parts = Array.isArray(content) ? (content as Record<string, unknown>[]) : []
  const text = parts
    .map((part) => {
      if (part.type === 'text') return String(part.text ?? '')
      if (part.type === 'resource') {
        const resource = part.resource as { uri?: string; text?: string } | undefined
        return resource?.text ?? `[resource ${resource?.uri ?? ''}]`
      }
      if (part.type === 'resource_link') return `[link ${String(part.uri ?? '')}]`
      return `[${String(part.type)} content, not shown]`
    })
    .join('\n')
  return text || (structured ? JSON.stringify(structured, null, 2) : '(no output)')
}

const NOT_FOUND = 'The command was not found. Check that it is installed and on your PATH.'

function friendly(error: unknown): string {
  const message = errorMessage(error)
  if (/ENOENT/.test(message)) return NOT_FOUND
  if (/Connection closed/i.test(message)) return 'The server exited before it finished starting.'
  if (/\b401\b|unauthorized/i.test(message)) return 'The server refused the credentials (401). Check the headers.'
  if (/net::ERR_|fetch failed|ECONNREFUSED|ENOTFOUND/.test(message)) {
    return `The address could not be reached (${message.replace(/^.*?(net::ERR_\w+).*$/, '$1')}).`
  }
  return message
}
