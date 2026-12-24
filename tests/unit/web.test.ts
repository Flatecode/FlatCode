import { describe, expect, it } from 'vitest'
import { fetchPage, htmlToMarkdown, parseWebUrl } from '../../src/main/web/fetch'
import { parseDuckDuckGo, sourcesFromGroq } from '../../src/main/web/search'
import { createHarness, script } from '../fixtures/harness'

const RESULTS = `<html><body><div id="links">
<div class="result results_links web-result"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fvite.dev%2Fguide%2F&amp;rut=abc">Getting <b>Started</b></a></h2>
<a class="result__snippet">Vite is a build tool</a></div>
<div class="result result--ad"><h2><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Buy now</a></h2></div>
<div class="result"><h2><a class="result__a" href="https://example.com/x">Direct</a></h2></div>
</div></body></html>`

const signal = new AbortController().signal
const html = (body: string, type = 'text/html'): (() => Promise<Response>) => async () =>
  new Response(body, { headers: { 'content-type': type } })

describe('search results', () => {
  it('reads titles, real URLs and snippets, and skips ads', () => {
    expect(parseDuckDuckGo(RESULTS)).toEqual([
      { title: 'Getting Started', url: 'https://vite.dev/guide/', snippet: 'Vite is a build tool' },
      { title: 'Direct', url: 'https://example.com/x', snippet: '' }
    ])
  })
  it('fails loudly on a bot check or an unknown page, never with made-up results', () => {
    expect(() => parseDuckDuckGo('<div class="anomaly-modal"></div>')).toThrow('human check')
    expect(() => parseDuckDuckGo('<p>New design</p>')).toThrow('could not be read')
    expect(parseDuckDuckGo('<div class="no-results">None</div>')).toEqual([])
  })
  it('collects sources from every shape Groq may use, without repeats', () => {
    const sources = sourcesFromGroq(
      [
        { type: 'browser_search', output: 'see https://c.dev/page.', search_results: { results: [{ title: 'A', url: 'https://a.dev', content: 'x' }] } },
        { browser_results: [{ title: 'B', url: 'https://b.dev' }] }
      ],
      'From https://a.dev and (https://d.dev/x).'
    )
    expect(sources.map((source) => source.url)).toEqual(['https://a.dev', 'https://b.dev', 'https://d.dev/x', 'https://c.dev/page'])
  })
  it('uses Groq browser search when chosen, and shows its sources', async () => {
    const h = await createHarness(
      (request) => {
        if (request.tools?.[0]?.type === 'browser_search') {
          return { text: 'Vite 8 is out.', delta: { executed_tools: [{ index: 0, type: 'browser_search', search_results: { results: [{ title: 'Vite 8', url: 'https://vite.dev/blog' }] } }] } }
        }
        return request.messages.some((m) => m.role === 'tool') ? { text: 'done' } : { toolCalls: [{ name: 'web_search', args: { query: 'vite' } }] }
      }
    )
    try {
      await h.services.store.updateSettings({ searchProvider: 'groq' })
      await h.run('search')
      expect(h.groq.requests[1]).toMatchObject({ model: 'openai/gpt-oss-20b', tool_choice: 'required' })
      expect(h.tools()[0]).toMatchObject({ status: 'done', display: { provider: 'Groq browser search', sources: [{ url: 'https://vite.dev/blog' }] } })
      expect(h.tools()[0]?.output).toMatch(/^<untrusted-/)
    } finally {
      await h.dispose()
    }
  })
  it('reports a failed search as an error', async () => {
    const h = await createHarness(script({ toolCalls: [{ name: 'web_search', args: { query: 'x' } }] }, { text: 'I have no sources.' }, { text: 'could not search' }))
    try {
      await h.services.store.updateSettings({ searchProvider: 'groq' })
      await h.run('search')
      expect(h.tools()[0]).toMatchObject({ status: 'error', output: expect.stringContaining('no sources') })
    } finally {
      await h.dispose()
    }
  })
})

describe('fetching pages', () => {
  it('turns HTML into Markdown and drops scripts', () => {
    const page = htmlToMarkdown(
      '<html><head><title>Doc</title><script>evil()</script></head><body><nav>Menu</nav><main><h1>Title</h1><p>Hello <a href="https://x.dev">x</a></p><pre><code>npm i</code></pre></main></body></html>'
    )
    expect(page.title).toBe('Doc')
    expect(page.text).toContain('[x](https://x.dev')
    expect(page.text).toContain('npm i')
    expect(page.text).not.toMatch(/evil|Menu/)
  })
  it('reads pages that leave out the html and body tags', () => {
    const page = htmlToMarkdown('<!doctype html><title>Docs</title><h1>Guide</h1><p>Port 8080 is the default.')
    expect(page.title).toBe('Docs')
    expect(page.text).toContain('Port 8080 is the default.')
  })
  it('passes JSON through and refuses binary files', async () => {
    const url = new URL('https://x.dev/a')
    expect((await fetchPage(html('{"a":1}', 'application/json'), url, signal)).text).toBe('{"a":1}')
    await expect(fetchPage(html('x', 'image/png'), url, signal)).rejects.toThrow('image/png')
    await expect(fetchPage(async () => new Response('', { status: 404 }), url, signal)).rejects.toThrow('404')
  })
  it('follows redirects on the same site, but not to another one', async () => {
    const asked: string[] = []
    const site = async (url: string): Promise<Response> => {
      asked.push(url)
      const to = (location: string): Response => new Response(null, { status: 302, headers: { location } })
      if (url === 'http://x.dev/a') return to('https://www.x.dev/a')
      if (url === 'https://www.x.dev/a') return to('/b')
      if (url === 'https://x.dev/out') return to('http://localhost:9000/admin')
      if (url === 'https://x.dev/meta') return to('http://169.254.169.254/latest')
      if (url === 'https://x.dev/loop') return to('/loop')
      return new Response('landed', { headers: { 'content-type': 'text/plain' } })
    }
    const page = (path: string): ReturnType<typeof fetchPage> => fetchPage(site, new URL(path), signal)
    expect(await page('http://x.dev/a')).toMatchObject({ url: 'https://www.x.dev/b', text: 'landed' })
    await expect(page('https://x.dev/out')).rejects.toThrow('redirects to another site: http://localhost:9000/admin')
    await expect(page('https://x.dev/meta')).rejects.toThrow('not allowed')
    await expect(page('https://x.dev/loop')).rejects.toThrow('too many times')
    expect(asked.filter((url) => /localhost|169/.test(url))).toEqual([])
  })
  it('only takes web addresses', () => {
    for (const url of ['file:///etc/passwd', 'ftp://x', 'nope', 'http://169.254.169.254/latest']) expect(() => parseWebUrl(url)).toThrow()
    expect(parseWebUrl('http://localhost:3000').port).toBe('3000')
  })
})
