import { z } from 'zod'
import type { ProcessManager } from '../terminal/processes'
import { resolveShell } from '../terminal/shells'
import { truncateMiddle } from '../util'
import { defineTool } from './define'
import { resolvePath } from './paths'
import { ToolInputError, type Permission, type Tool } from './types'

export function commandTools(processes: ProcessManager): Tool[] {
  const runCommand = defineTool({
    name: 'run_command',
    description:
      'Run a shell command in the project folder and get its output and exit code. It cannot answer prompts, so pass flags like --yes. Set background to true for dev servers and watchers.',
    input: z.object({
      command: z.string().min(1),
      cwd: z.string().nullish().describe('Folder to run in, default the project folder'),
      timeout_seconds: z.number().int().min(1).max(3600).nullish(),
      background: z.boolean().nullish()
    }),
    prepare: async (input, ctx) => {
      const cwd = await resolvePath(ctx.projectPath, input.cwd ?? '.')
      const permission: Permission = cwd.inside
        ? {
            kind: 'command',
            reason: 'The agent wants to run this command.',
            remember: { key: `command:${cwd.abs}:${input.command}`, label: 'Allow this exact command in this chat' }
          }
        : { kind: 'outside', reason: `This runs in ${cwd.abs}, outside the open project folder.` }
      const display = { type: 'command' as const, command: input.command, cwd: cwd.shown, exitCode: null }
      return {
        title: input.command,
        display,
        permission,
        execute: async () => {
          const options = { command: input.command, cwd: cwd.abs, shell: resolveShell(ctx.settings.shell) }
          if (input.background) {
            const info = await processes.startBackground(options, 2500, ctx.signal)
            const first = await processes.readNew(info.id, 0, ctx.signal)
            const output = truncateMiddle(first?.output ?? '', ctx.maxOutputChars)
            if (output) ctx.onOutput(output)
            const state = info.running ? `Running in the background as ${info.id}.` : `Exited with code ${info.exitCode}.`
            return {
              text: `${state}\n${output || '(no output yet)'}`,
              isError: !info.running && info.exitCode !== 0,
              display: { ...display, exitCode: info.exitCode, processId: info.id }
            }
          }
          const seconds = input.timeout_seconds ?? ctx.settings.commandTimeoutSec
          const result = await processes.run(options, seconds * 1000, ctx.signal, ctx.onOutput)
          const output = truncateMiddle(result.output.trimEnd(), ctx.maxOutputChars) || '(no output)'
          const ending = result.timedOut
            ? `Stopped after ${seconds}s. For servers and watchers use background: true.`
            : `Exit code ${result.exitCode}`
          return {
            text: `${output}\n\n${ending}`,
            isError: result.timedOut || result.exitCode !== 0,
            display: { ...display, exitCode: result.exitCode }
          }
        }
      }
    }
  })

  const commandOutput = defineTool({
    name: 'command_output',
    description: 'Get new output from a background process, optionally waiting for it to finish.',
    input: z.object({ id: z.string(), wait_seconds: z.number().int().min(0).max(300).nullish() }),
    prepare: async (input, ctx) => ({
      title: input.id,
      display: { type: 'text' },
      permission: { kind: 'none' },
      execute: async () => {
        const result = await processes.readNew(input.id, (input.wait_seconds ?? 0) * 1000, ctx.signal)
        if (!result) throw new ToolInputError(`There is no background process ${input.id}.`)
        const state = result.info.running ? 'Still running.' : `Exited with code ${result.info.exitCode}.`
        return { text: `${state}\n${truncateMiddle(result.output, ctx.maxOutputChars) || '(no new output)'}` }
      }
    })
  })

  const stopCommand = defineTool({
    name: 'stop_command',
    description: 'Stop a background process you started.',
    input: z.object({ id: z.string() }),
    prepare: async (input) => ({
      title: input.id,
      display: { type: 'text' },
      permission: { kind: 'none' },
      execute: async () => {
        if (!(await processes.stop(input.id))) throw new ToolInputError(`There is no background process ${input.id}.`)
        return { text: `Stopped ${input.id}.` }
      }
    })
  })

  return [runCommand, commandOutput, stopCommand]
}
