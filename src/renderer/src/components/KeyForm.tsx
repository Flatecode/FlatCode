import { useState } from 'react'
import { messageOf } from '../lib/api'
import { saveKey, useApp } from '../lib/store'
import { ExternalLink } from './Markdown'
import { Button, Field, inputClass } from './ui'

export function KeyForm({ onSaved, submitLabel = 'Save key' }: { onSaved?: () => void; submitLabel?: string }) {
  const encrypted = useApp((state) => state.info?.encryptionAvailable ?? true)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await saveKey(value.trim())
      setValue('')
      onSaved?.()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (value.trim()) void save()
      }}
    >
      <Field
        label="Groq API key"
        error={error}
        hint={
          <>
            Create one at{' '}
            <ExternalLink href="https://console.groq.com/keys" className="text-accent hover:underline">
              console.groq.com/keys
            </ExternalLink>
            .{' '}
            {encrypted
              ? 'It is encrypted with your Windows account and sent only to Groq.'
              : 'This system has no secure storage, so the key is kept only until you close FlatCode.'}
          </>
        }
      >
        {(id) => (
          <div className="flex gap-2">
            <input
              id={id}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="gsk_..."
              className={`${inputClass} font-mono`}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            <Button type="submit" variant="primary" className="h-8" busy={busy} disabled={!value.trim()}>
              {submitLabel}
            </Button>
          </div>
        )}
      </Field>
    </form>
  )
}
