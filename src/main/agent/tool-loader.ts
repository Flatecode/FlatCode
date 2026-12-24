import { z } from 'zod'
import type { GroqTool } from '../groq/types'
import { defineTool } from '../tools/define'
import { ToolInputError, type Tool } from '../tools/types'
import { estimateTools } from './context'

/** Groq accepts at most 128 tools in one request. */
export const MAX_TOOLS = 128
export const LOADER = 'load_connector_tools'
/** Connector tools are sent in full only while they stay below these, because every step pays for them. */
const FULL_TOKENS = 6000
const FULL_SHARE = 0.2
const LOADED_SHARE = 0.35

const isConnectorTool = (tool: { name: string }): boolean => tool.name.startsWith('mcp__')

function define({ name, description, parameters }: Tool): GroqTool {
  return { type: 'function', function: { name, description, parameters } }
}

/**
 * Chooses which tools the model gets. One connector can define more tokens of tools than a small
 * Groq plan allows per minute. When they do not fit, the model sees only their names, and loads
 * the few it needs. `loaded` is what it asked for so far, newest last.
 */
export function selectTools(all: Tool[], loaded: string[], promptBudget: number): GroqTool[] {
  const connectors = all.filter(isConnectorTool)
  const everything = all.map(define)
  const allowance = Math.min(FULL_TOKENS, promptBudget * FULL_SHARE)
  if (connectors.length === 0 || (all.length <= MAX_TOOLS && estimateTools(connectors.map(define)) <= allowance)) {
    return everything
  }

  const builtIn = all.filter((tool) => !isConnectorTool(tool)).map(define)
  const picked: GroqTool[] = []
  for (const name of loaded.toReversed()) {
    const tool = connectors.find((candidate) => candidate.name === name)
    if (!tool) continue
    const next = [...picked, define(tool)]
    const fits = estimateTools(next) <= promptBudget * LOADED_SHARE && builtIn.length + next.length < MAX_TOOLS
    if (picked.length > 0 && !fits) break
    picked.push(define(tool))
  }
  // The loader itself needs no session here: only its description is sent.
  return [...builtIn, define(loaderTool(connectors, loaded, Math.floor(promptBudget * 0.4))), ...picked]
}

/** Puts names at the newest end of `loaded`. */
export function markLoaded(loaded: string[], names: string[]): void {
  const rest = loaded.filter((name) => !names.includes(name))
  loaded.splice(0, loaded.length, ...rest, ...names)
}

export function loaderTool(all: Tool[], loaded: string[], maxListChars = 4000): Tool {
  const connectors = all.filter(isConnectorTool)
  return defineTool({
    name: LOADER,
    description: `Load tools of the user's connectors so that you can call them. Load only what the task needs, up to 6 at once. Give exact names, or a few words to search for one. Available:\n${nameList(connectors, maxListChars)}`,
    input: z.object({ tools: z.array(z.string().min(1).max(200)).min(1).max(20) }),
    prepare: async (input) => ({
      title: input.tools.join(', '),
      display: { type: 'text' },
      permission: { kind: 'none' },
      execute: async () => {
        const found = [...new Set(input.tools.flatMap((wanted) => findTools(connectors, wanted)))]
        if (found.length === 0) throw new ToolInputError(`No connector tool matches ${input.tools.join(', ')}.`)
        markLoaded(loaded, found.map((tool) => tool.name))
        return { text: `Loaded. You can call these now: ${found.map((tool) => tool.name).join(', ')}` }
      }
    })
  })
}

/** "mcp__github__: get_me, list_issues", one line per connector, to save tokens. */
function nameList(connectors: Tool[], maxChars: number): string {
  const groups = new Map<string, string[]>()
  for (const { name } of connectors) {
    const [, prefix = '', rest = name] = /^(mcp__.+?__)(.*)$/.exec(name) ?? []
    groups.set(prefix, [...(groups.get(prefix) ?? []), rest])
  }
  const text = [...groups].map(([prefix, names]) => `${prefix} + ${names.join(', ')}`).join('\n')
  return text.length <= maxChars ? text : `${text.slice(0, text.lastIndexOf(',', maxChars))}, and more. Search for the rest.`
}

function findTools(connectors: Tool[], wanted: string): Tool[] {
  const exact = connectors.filter((tool) => tool.name === wanted || tool.name.endsWith(`__${wanted}`))
  if (exact.length > 0) return exact
  const words = wanted.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  if (words.length === 0) return []
  return connectors
    .map((tool) => {
      const name = tool.name.toLowerCase()
      const text = `${name} ${tool.description.toLowerCase()}`
      return { tool, score: words.reduce((sum, word) => sum + (name.includes(word) ? 2 : text.includes(word) ? 1 : 0), 0) }
    })
    .filter(({ score }) => score >= words.length)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ tool }) => tool)
}
