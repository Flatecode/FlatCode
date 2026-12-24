export function timeAgo(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function duration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
}

export function compact(value: number): string {
  if (value < 1000) return String(value)
  const thousands = value / 1000
  return `${thousands < 10 ? thousands.toFixed(1) : Math.round(thousands)}K`
}

/** "openai/gpt-oss-120b" -> "gpt-oss-120b" */
export function modelName(id: string): string {
  return id.split('/').at(-1) ?? id
}

const LANGUAGES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', rb: 'ruby', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', swift: 'swift',
  cs: 'csharp', fs: 'fsharp', c: 'cpp', h: 'cpp', cpp: 'cpp', hpp: 'cpp', cc: 'cpp', php: 'php',
  html: 'html', vue: 'html', svelte: 'html', css: 'css', scss: 'scss', less: 'less',
  md: 'markdown', mdx: 'mdx', yml: 'yaml', yaml: 'yaml', xml: 'xml', svg: 'xml', csproj: 'xml',
  sh: 'shell', bash: 'shell', ps1: 'powershell', bat: 'bat', cmd: 'bat', sql: 'sql', lua: 'lua',
  r: 'r', dart: 'dart', ini: 'ini', toml: 'ini', graphql: 'graphql', proto: 'proto', json: 'javascript', jsonc: 'javascript'
}
export function languageOf(path: string): string {
  const name = path.split('/').at(-1)?.toLowerCase() ?? ''
  if (name === 'dockerfile') return 'dockerfile'
  return LANGUAGES[name.split('.').at(-1) ?? ''] ?? 'plaintext'
}

export const isMac = navigator.platform.startsWith('Mac')
export const MOD = isMac ? 'Cmd' : 'Ctrl'
