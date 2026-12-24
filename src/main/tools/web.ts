import { z } from 'zod'
import type { FetchLike } from '../groq/client'
import { fetchPage, parseWebUrl } from '../web/fetch'
import type { WebSearcher } from '../web/search'
import { abortable, truncateMiddle } from '../util'
import { defineTool } from './define'
import type { Tool } from './types'
import { wrapUntrusted } from './untrusted'

export function webTools(searcher: WebSearcher, fetchFn: FetchLike): Tool[] {
  const webSearch = defineTool({
    name: 'web_search',
    description: 'Search the live web. Returns titles, URLs and snippets. Cite the URLs you rely on.',
    input: z.object({ query: z.string().min(1).max(400) }),
    prepare: async (input, ctx) => ({
      title: input.query,
      display: { type: 'sources', sources: [] },
      permission: {
        kind: 'web',
        reason: 'The agent wants to send this search to the web.',
        remember: { key: 'web-search', label: 'Allow web searches in this chat' }
      },
      execute: async () => {
        const result = await searcher.search(input.query, ctx.settings.searchProvider, ctx.signal)
        const display = { type: 'sources' as const, provider: result.provider, sources: result.sources }
        if (result.sources.length === 0) return { text: 'No results.', display }
        const list = result.sources
          .map((source, i) => `${i + 1}. ${source.title}\n   ${source.url}\n   ${source.snippet ?? ''}`)
          .join('\n')
        const body = result.answer ? `${result.answer}\n\nSources:\n${list}` : list
        return { text: wrapUntrusted(`web search: ${input.query}`, truncateMiddle(body, ctx.maxOutputChars)), display }
      }
    })
  })

  const webFetch = defineTool({
    name: 'web_fetch',
    description: 'Fetch a web page and return its text as Markdown.',
    input: z.object({ url: z.string().min(1).max(4000) }),
    prepare: async (input, ctx) => {
      const url = parseWebUrl(input.url)
      return {
        title: url.href,
        display: { type: 'sources', sources: [{ title: url.hostname, url: url.href }] },
        permission: {
          kind: 'web',
          reason: 'The agent wants to open this page.',
          remember: { key: `web-fetch:${url.host}`, label: `Allow pages from ${url.host} in this chat` }
        },
        execute: async () => {
          const page = await abortable(fetchPage(fetchFn, url, ctx.signal), ctx.signal)
          return {
            text: wrapUntrusted(page.url, truncateMiddle(`# ${page.title}\n\n${page.text}`, ctx.maxOutputChars)),
            display: { type: 'sources', sources: [{ title: page.title, url: page.url }] }
          }
        }
      }
    }
  })

  return [webSearch, webFetch]
}
