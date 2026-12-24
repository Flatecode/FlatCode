import { promises as fs } from 'node:fs'
import { join } from 'node:path'

/** Commands the project itself defines for checking work, used in the prompt and for the reminder. */
export async function detectChecks(projectPath: string): Promise<string[]> {
  const read = (name: string): Promise<string | null> => fs.readFile(join(projectPath, name), 'utf8').catch(() => null)
  const checks: string[] = []

  const pkg = await read('package.json')
  if (pkg) {
    try {
      const scripts = (JSON.parse(pkg) as { scripts?: Record<string, string> }).scripts ?? {}
      const names = await fs.readdir(projectPath)
      const runner = names.includes('pnpm-lock.yaml')
        ? 'pnpm'
        : names.includes('yarn.lock')
          ? 'yarn'
          : names.some((name) => name.startsWith('bun.lock'))
            ? 'bun'
            : 'npm'
      for (const name of ['test', 'typecheck', 'lint', 'build']) {
        if (scripts[name] && !/no test specified/.test(scripts[name])) checks.push(`${runner} run ${name}`)
      }
    } catch {
      // A broken package.json is something for the agent to find, not for us to crash on.
    }
  }
  if (await read('Cargo.toml')) checks.push('cargo test', 'cargo build')
  if (await read('go.mod')) checks.push('go test ./...', 'go build ./...')
  if ((await read('pytest.ini')) || /\[tool\.pytest|pytest/.test((await read('pyproject.toml')) ?? '')) checks.push('pytest')
  const names = await fs.readdir(projectPath).catch(() => [] as string[])
  if (names.some((name) => /\.(sln|slnx|csproj|fsproj)$/.test(name))) checks.push('dotnet test', 'dotnet build')
  if (/^test:/m.test((await read('Makefile')) ?? '')) checks.push('make test')
  return checks
}

export async function loadInstructions(projectPath: string): Promise<string | null> {
  const text = await fs.readFile(join(projectPath, 'FLATCODE.md'), 'utf8').catch(() => null)
  return text?.trim() ? text.trim() : null
}

export async function topLevelListing(projectPath: string): Promise<string> {
  const entries = await fs.readdir(projectPath, { withFileTypes: true }).catch(() => [])
  const names = entries
    .filter((entry) => entry.name !== '.git')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => entry.name + (entry.isDirectory() ? '/' : ''))
  const shown = names.slice(0, 60)
  return shown.join('  ') + (names.length > shown.length ? `  (+${names.length - shown.length} more)` : '')
}
