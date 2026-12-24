import { Check, FolderOpen } from 'lucide-react'
import type { ReactNode } from 'react'
import { pickProject, skipSetup, useApp } from '../lib/store'
import { KeyForm } from './KeyForm'
import { Logo } from './Logo'
import { Button, cx } from './ui'

/** First run: a key, unless the app came with one, then a folder. */
export function Setup() {
  const { hasKey, builtIn } = useApp((state) => state.key)
  return (
    <main className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-8">
      <div className="w-full max-w-[460px]">
        <Logo size={32} />
        <h1 className="mt-5 text-xl font-semibold tracking-tight">Set up FlatCode</h1>
        <p className="mt-1.5 text-base text-balance text-ink-2">A coding agent that reads, edits and runs your project, using models on Groq.</p>
        <ol className="mt-8 flex flex-col gap-6">
          {!builtIn && (
            <Step number={1} title="Connect Groq" done={hasKey} active={!hasKey}>
              {hasKey ? <p className="text-ink-3">Your key works and is saved.</p> : <KeyForm submitLabel="Check and save" />}
            </Step>
          )}
          <Step number={builtIn ? 1 : 2} title="Open a project folder" done={false} active={hasKey}>
            <p className="mb-3 text-ink-3">The agent stays inside this folder unless you approve otherwise.</p>
            <Button variant={hasKey ? 'primary' : 'default'} icon={FolderOpen} onClick={() => void pickProject()}>
              Open folder
            </Button>
          </Step>
        </ol>
        <button type="button" onClick={skipSetup} className="mt-8 text-ink-3 underline-offset-2 hover:text-ink hover:underline">
          Skip and look around
        </button>
      </div>
    </main>
  )
}

function Step({ number, title, done, active, children }: { number: number; title: string; done: boolean; active: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3.5">
      <span
        className={cx(
          'tabular mt-px flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
          done ? 'bg-good-soft text-good' : active ? 'bg-accent text-accent-ink' : 'border border-line-strong text-ink-3'
        )}
      >
        {done ? <Check size={13} strokeWidth={2.5} aria-label="Done" /> : number}
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="mb-2 text-base font-semibold">{title}</h2>
        {children}
      </div>
    </li>
  )
}
