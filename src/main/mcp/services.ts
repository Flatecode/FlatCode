import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ConnectRequest, McpServerInput } from '@shared/types'
import type { FetchLike } from '../groq/client'

export const GITHUB = { api: 'https://api.github.com', mcp: 'https://api.githubcopilot.com/mcp/' }

const STUDIO_HINT =
  'Open Roblox Studio and check that "Enable Studio as MCP server" is on: Assistant, the ... menu, Manage MCP Servers.'

export interface Service {
  input: McpServerInput
  /** The signed-in name, to show the user whose account it is. */
  account: string | null
  /** Added to the error when the connection fails. */
  hint: string | null
}

/** Works out how to reach a well-known service, checking first what can be checked. */
export async function describeService(request: ConnectRequest, fetchFn: FetchLike, github = GITHUB): Promise<Service> {
  if (request.service === 'roblox') {
    return {
      account: null,
      hint: STUDIO_HINT,
      input: { name: 'Roblox Studio', enabled: true, transport: { type: 'stdio', command: studioServer(), args: [], env: [] } }
    }
  }
  return {
    account: await githubLogin(request.token, fetchFn, github.api),
    hint: null,
    input: {
      name: 'GitHub',
      enabled: true,
      transport: {
        type: 'http',
        url: github.mcp,
        headers: [
          { name: 'Authorization', value: `Bearer ${request.token}` },
          { name: 'X-MCP-Toolsets', value: 'context,repos,issues,pull_requests,actions' }
        ]
      }
    }
  }
}

async function githubLogin(token: string, fetchFn: FetchLike, api: string): Promise<string> {
  const response = await fetchFn(`${api}/user`, {
    signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'FlatCode' }
  }).catch((error: unknown) => {
    throw new Error('GitHub could not be reached. Check your internet connection.', { cause: error })
  })
  if (response.status === 401) throw new Error('GitHub rejected this token. Check that you copied all of it and that it has not expired.')
  if (!response.ok) throw new Error(`GitHub answered with status ${response.status}. Try again in a moment.`)
  const user = (await response.json()) as { login?: unknown }
  return typeof user.login === 'string' ? user.login : 'your account'
}

/** The MCP server that comes with Roblox Studio: https://create.roblox.com/docs/studio/mcp */
function studioServer(): string {
  let path: string
  if (process.platform === 'win32') path = join(process.env.LOCALAPPDATA ?? '', 'Roblox', 'mcp.bat')
  else if (process.platform === 'darwin') path = '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'
  else throw new Error('Roblox Studio only runs on Windows and macOS.')
  if (!existsSync(path)) {
    throw new Error('Roblox Studio was not found. Install or update it, open it once, then try again.')
  }
  return path
}
