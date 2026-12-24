// A small real MCP server. Usage: node mcp-server.mjs [stdio | http]
import { randomUUID } from 'node:crypto'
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
  return server
}

export async function startHttp(token) {
  const sessions = new Map()
  const http = createServer(async (req, res) => {
    if (token && req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end('unauthorized')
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
    close: () => {
      http.closeAllConnections()
      http.close()
    }
  }
}

if (process.argv[2] === 'stdio') await buildServer().connect(new StdioServerTransport())
