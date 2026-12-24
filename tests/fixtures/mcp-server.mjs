// A small real MCP server. Usage: node mcp-server.mjs [stdio | http]
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

export function buildServer() {
  const server = new McpServer({ name: 'fixture', version: '1.0.0' })
  server.registerTool('echo', { description: 'Repeat text', inputSchema: { text: z.string() } }, ({ text }) => ({
    content: [{ type: 'text', text: `echo: ${text}` }]
  }))
  server.registerTool('token', { description: 'Show the configured token' }, () => ({
    content: [{ type: 'text', text: `token=${process.env.FIXTURE_TOKEN ?? 'none'}` }]
  }))
  if (process.env.FIXTURE_NEEDS) {
    server.registerTool('grow', { description: 'Add a tool while running' }, () => {
      server.registerTool('late', { description: 'Added later' }, () => ({ content: [{ type: 'text', text: 'late' }] }))
      return { content: [{ type: 'text', text: 'grown' }] }
    })
  }
  // Bulky tools, to stand in for servers such as GitHub's.
  for (let i = 1; i <= Number(process.env.FIXTURE_EXTRA ?? 0); i++) {
    server.registerTool(`report_${i}`, { description: `Report ${i}. ${'Long explanation. '.repeat(60)}`, inputSchema: { id: z.number() } }, ({ id }) => ({
      content: [{ type: 'text', text: `report ${i} for ${id}` }]
    }))
  }
  return server
}

export async function startHttp(token) {
  const sessions = new Map()
  const http = createServer(async (req, res) => {
    if (token && req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end('unauthorized')
    // The one part of GitHub's REST API that connecting uses.
    if (req.url === '/user') return res.setHeader('content-type', 'application/json').end('{"login":"octocat"}')
    let transport = sessions.get(req.headers['mcp-session-id'])
    if (!transport) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => sessions.set(id, transport)
      })
      await buildServer().connect(transport)
    }
    await transport.handleRequest(req, res)
  })
  await new Promise((done) => http.listen(0, '127.0.0.1', done))
  return {
    url: `http://127.0.0.1:${http.address().port}/mcp`,
    setToken: (value) => (token = value),
    close: () => {
      http.closeAllConnections()
      http.close()
    }
  }
}

// Stands in for Studio being closed until this file exists.
if (process.env.FIXTURE_NEEDS && !existsSync(process.env.FIXTURE_NEEDS)) process.exit(1)
if (process.argv[2] === 'stdio') await buildServer().connect(new StdioServerTransport())
