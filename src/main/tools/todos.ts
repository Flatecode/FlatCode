import { z } from 'zod'
import { defineTool } from './define'
import type { Tool } from './types'

const updateTodos = defineTool({
  name: 'update_todos',
  description:
    'Replace the to-do list the user sees. Use it for work with three or more steps. Keep exactly one item in_progress and mark items completed as soon as they are done.',
  input: z.object({
    todos: z
      .array(z.object({ content: z.string().min(1), status: z.enum(['pending', 'in_progress', 'completed']) }))
      .max(50)
  }),
  prepare: async (input) => {
    const done = input.todos.filter((todo) => todo.status === 'completed').length
    return {
      title: `${done} of ${input.todos.length} done`,
      display: { type: 'todos', todos: input.todos },
      permission: { kind: 'none' },
      execute: async () => ({ text: 'To-do list updated.' })
    }
  }
})

export const todoTools: Tool[] = [updateTodos]
