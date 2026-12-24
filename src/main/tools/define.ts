import { z } from 'zod'
import { ToolInputError, type Tool, type ToolSpec } from './types'

export function defineTool<S extends z.ZodType>(spec: ToolSpec<S>): Tool {
  const { $schema: _schema, ...parameters } = z.toJSONSchema(spec.input, { io: 'input', target: 'draft-7' })
  return {
    name: spec.name,
    description: spec.description,
    parameters,
    prepare: async (args, ctx) => {
      const parsed = spec.input.safeParse(args)
      if (!parsed.success) throw new ToolInputError(`Invalid arguments: ${z.prettifyError(parsed.error)}`)
      return spec.prepare(parsed.data, ctx)
    }
  }
}
