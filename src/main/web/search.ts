import { parseHTML } from 'linkedom'
import type { SearchProvider, Source } from '@shared/types'
import type { FetchLike, GroqClient } from '../groq/client'
import type { ExecutedTool } from '../groq/types'
import { errorMessage } from '../util'

export interface SearchResult {
  provider: 'DuckDuckGo' | 'Groq browser search'
  sources: Source[]
  /** Groq's written answer, when it did the searching. */
  answer?: string
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

export class WebSearcher {
  constructor(
    private readonly fetchFn: FetchLike,
    private readonly groq: GroqClient,
    /** A model on this account that supports Groq's browser_search tool, if any. */
    private readonly browserModel: () => Promise<string | null>
  ) {}

  async search(query: string, provider: SearchProvider, signal: AbortSignal): Promise<SearchResult> {
    if (provider === 'groq') return this.viaGroq(query, signal)
    if (provider === 'duckduckgo') return this.viaDuckDuckGo(query, signal)
    try {
      return await this.viaDuckDuckGo(query, signal)
    } catch (first) {
      if (signal.aborted) throw first
      try {
        return await this.viaGroq(query, signal)
      } catch (second) {
        if (signal.aborted) throw second
        throw new Error(
          `Web search failed. DuckDuckGo: ${errorMessage(first)}. Groq browser search: ${errorMessage(second)}.`,
          { cause: second }
        )
      }
    }
  }

  private async viaDuckDuckGo(query: string, signal: AbortSignal): Promise<SearchResult> {
    const response = await this.fetchFn(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.8' }
    })
    // It sends its human check with status 202.
    if (response.status !== 200 && response.status !== 202) throw new Error(`it answered with status ${response.status}`)
    return { provider: 'DuckDuckGo', sources: parseDuckDuckGo(await response.text()) }
  }

  private async viaGroq(query: string, signal: AbortSignal): Promise<SearchResult> {
    const model = await this.browserModel()
    if (!model) throw new Error('no model on this account supports it')
    const result = await this.groq.streamChat(
      {
        model,
        messages: [
          {
            role: 'user',
            content: `Search the web for: ${query}\n\nAnswer in a few sentences, then list the full URL of every source you used.`
          }
        ],
        tools: [{ type: 'browser_search' }],
        tool_choice: 'required',
        max_completion_tokens: 2048,
        reasoning_effort: 'low'
      },
      signal
    )
    const sources = sourcesFromGroq(result.executedTools, result.text)
    if (sources.length === 0) throw new Error('it returned no sources')
    return { provider: 'Groq browser search', sources, answer: result.text }
  }
}

export function parseDuckDuckGo(html: string): Source[] {
  const { document } = parseHTML(html)
  if (document.querySelector('.anomaly-modal, #challenge-form')) throw new Error('it asked for a human check')
  const sources: Source[] = []
  for (const result of document.querySelectorAll('.result:not(.result--ad)')) {
    const link = result.querySelector('a.result__a')
    const url = unwrapRedirect(link?.getAttribute('href') ?? '')
    const title = clean(link?.textContent)
    if (!url || !title) continue
    sources.push({ title, url, snippet: clean(result.querySelector('.result__snippet')?.textContent) })
  }
  // A page with neither results nor the "no results" notice is a layout we do not understand.
  if (sources.length === 0 && !document.querySelector('.no-results, .result--no-result')) {
    throw new Error('its results page could not be read')
  }
  return sources.slice(0, 10)
}

function unwrapRedirect(href: string): string | null {
  try {
    const url = new URL(href, 'https://duckduckgo.com')
    const target = url.hostname.endsWith('duckduckgo.com') ? url.searchParams.get('uddg') : url.href
    return target && /^https?:\/\//.test(target) ? target : null
  } catch {
    return null
  }
}

export function sourcesFromGroq(executed: ExecutedTool[], answer: string): Source[] {
  const found = new Map<string, Source>()
  const add = (url: string | undefined, title: string | undefined, snippet?: string): void => {
    if (!url || !/^https?:\/\//.test(url) || found.has(url)) return
    found.set(url, { url, title: clean(title) || new URL(url).hostname, snippet: clean(snippet)?.slice(0, 300) })
  }
  const scan = (text: string): void => {
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`)\]】]+/g)) {
      const url = match[0].replace(/[.,;:!?]+$/, '')
      if (URL.canParse(url)) add(url, undefined)
    }
  }
  for (const tool of executed) {
    for (const item of [...(tool.search_results?.results ?? []), ...(tool.browser_results ?? [])]) {
      add(item.url, item.title, item.content)
    }
  }
  scan(answer)
  for (const tool of executed) scan(tool.output ?? '')
  return [...found.values()].slice(0, 10)
}

function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}
