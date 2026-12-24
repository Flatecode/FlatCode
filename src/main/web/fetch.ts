import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'
import type { FetchLike } from '../groq/client'
import { ToolInputError } from '../tools/types'

const MAX_BYTES = 5 * 1024 * 1024

export interface FetchedPage {
  url: string
  title: string
  text: string
}

export function parseWebUrl(input: string): URL {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new ToolInputError('Give a full URL, starting with https://.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ToolInputError('Only http and https URLs can be fetched.')
  }
  // Cloud metadata services hand out credentials to anything that asks.
  if (/^(169\.254\.|\[fe80:|\[fd00:ec2::254\]|metadata\.google\.internal$)/i.test(url.hostname)) {
    throw new ToolInputError('That address is not allowed.')
  }
  return url
}

export async function fetchPage(fetchFn: FetchLike, url: URL, signal: AbortSignal): Promise<FetchedPage> {
  const response = await fetchFn(url.href, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    redirect: 'follow',
    credentials: 'omit',
    headers: { 'User-Agent': 'FlatCode', Accept: 'text/html,text/markdown,application/json,text/*;q=0.9,*/*;q=0.1' }
  })
  if (!response.ok) throw new Error(`${url.hostname} answered with status ${response.status}`)
  const finalUrl = response.url || url.href
  const type = (response.headers.get('content-type') ?? 'text/plain').toLowerCase()
  if (!/^(text\/|application\/(json|xml|xhtml|javascript|[\w.-]+\+(json|xml)))/.test(type)) {
    await response.body?.cancel()
    throw new Error(`${finalUrl} is ${type.split(';')[0]}, which cannot be read as text`)
  }
  const body = await readLimited(response)
  if (!/html/.test(type)) return { url: finalUrl, title: finalUrl, text: body }
  return { url: finalUrl, ...htmlToMarkdown(body) }
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.length
    if (size > MAX_BYTES) {
      await reader.cancel()
      break
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

export function htmlToMarkdown(html: string): { title: string; text: string } {
  const { document } = parseHTML(html)
  const title = (document.querySelector('title')?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const fallback = parseHTML(html).document
  for (const node of fallback.querySelectorAll('script, style, noscript, svg, iframe, template, nav, footer')) node.remove()
  const plain = fallback.body?.innerHTML || fallback.documentElement?.innerHTML || ''

  let article: string | null = null
  try {
    article = new Readability(document as unknown as Document).parse()?.content ?? null
  } catch {
    // Not an article; use the cleaned page.
  }
  const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
  turndown.remove(['script', 'style', 'img' as never])
  let text = turndown.turndown(article ?? plain)
  // Readability sometimes keeps one paragraph of an index page; prefer the full page then.
  if (article && text.length < 400) text = turndown.turndown(plain)
  return { title: title || 'Untitled', text: text.replace(/\n{3,}/g, '\n\n').trim() }
}
