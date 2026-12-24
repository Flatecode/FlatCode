import { X, type LucideIcon } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentPropsWithRef,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'

export const cx = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(' ')

type Variant = 'primary' | 'default' | 'ghost' | 'danger'
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-110 active:brightness-95',
  default: 'border border-line-strong bg-surface text-ink hover:bg-hover',
  ghost: 'text-ink-2 hover:bg-hover hover:text-ink',
  danger: 'border border-line-strong bg-surface text-bad hover:bg-bad-soft'
}

interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: Variant
  icon?: LucideIcon
  busy?: boolean
}
export function Button({ variant = 'default', icon: Icon, busy, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || busy}
      className={cx(
        'no-drag inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm font-medium transition-colors disabled:opacity-45 disabled:pointer-events-none',
        VARIANTS[variant],
        className
      )}
      {...rest}
    >
      {busy ? <Spinner /> : Icon ? <Icon size={14} strokeWidth={1.9} aria-hidden /> : null}
      {children}
    </button>
  )
}

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> {
  icon: LucideIcon
  label: string
  shortcut?: string
  active?: boolean
  size?: number
}
export function IconButton({ icon: Icon, label, shortcut, active, size = 16, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={shortcut ? `${label} (${shortcut})` : label}
      className={cx(
        'no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:pointer-events-none disabled:opacity-40',
        active && 'bg-hover text-ink',
        className
      )}
      {...rest}
    >
      <Icon size={size} strokeWidth={1.75} aria-hidden />
    </button>
  )
}

export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className="inline-block shrink-0 animate-spin rounded-full border-[1.75px] border-current border-t-transparent opacity-80"
      style={{ width: size, height: size }}
    />
  )
}

export function Kbd({ children }: { children: string }) {
  return (
    <span className="inline-flex gap-0.5">
      {children.split('+').map((key) => (
        <kbd key={key} className="min-w-5 rounded-sm border border-line-strong px-1 text-center font-sans text-xs text-ink-3">
          {key}
        </kbd>
      ))}
    </span>
  )
}

export function Empty({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-8 text-center">
      <Icon size={20} strokeWidth={1.5} className="mb-2 text-ink-3" aria-hidden />
      <p className="font-medium">{title}</p>
      {children && <p className="max-w-64 text-ink-3">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

export function Loading({ label }: { label: string }) {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-ink-3">
      <Spinner /> {label}
    </div>
  )
}

export function Toggle({ checked, onChange, label, disabled, title }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative h-[18px] w-8 shrink-0 rounded-full transition-colors disabled:opacity-40',
        checked ? 'bg-accent' : 'bg-line-strong'
      )}
    >
      <span
        className={cx(
          'absolute top-0.5 left-0.5 size-3.5 rounded-full bg-white shadow-sm transition-transform',
          checked && 'translate-x-3.5'
        )}
      />
    </button>
  )
}

export const inputClass =
  'selectable h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 text-sm text-ink placeholder:text-ink-3 focus:border-accent disabled:opacity-50'

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode }) {
  const id = useId()
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children(id)}
      {error ? <p role="alert" className="text-bad">{error}</p> : hint ? <p className="text-ink-3">{hint}</p> : null}
    </div>
  )
}

/** Closes on outside click, Escape and window blur. */
export function useDismiss(open: boolean, close: () => void, ...refs: RefObject<HTMLElement | null>[]): void {
  const latest = useRef({ close, refs })
  useLayoutEffect(() => {
    latest.current = { close, refs }
  })
  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent): void => {
      if (!latest.current.refs.some((ref) => ref.current?.contains(event.target as Node))) latest.current.close()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      latest.current.close()
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])
}

export interface MenuOption {
  value: string
  label: string
  description?: string
  icon?: LucideIcon
  tone?: 'bad' | 'warn'
}
interface MenuProps {
  label: string
  options: MenuOption[]
  value?: string
  onSelect: (value: string) => void
  trigger: (open: boolean) => ReactNode
  triggerClass?: string
  align?: 'left' | 'right'
  width?: number
  footer?: ReactNode
  disabled?: boolean
}

/** A button that opens a keyboard-friendly list next to it. */
export function Menu({ label, options, value, onSelect, trigger, triggerClass, align = 'left', width = 240, footer, disabled }: MenuProps) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [place, setPlace] = useState({ left: 0, top: 0 as number | undefined, bottom: undefined as number | undefined, maxHeight: 320 })
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(open, close, button, list)

  const show = (): void => {
    const rect = button.current?.getBoundingClientRect()
    if (!rect) return
    const below = window.innerHeight - rect.bottom
    const left = Math.max(8, Math.min(align === 'left' ? rect.left : rect.right - width, window.innerWidth - width - 8))
    setPlace(
      below > 280 || below > rect.top
        ? { left, top: rect.bottom + 4, bottom: undefined, maxHeight: below - 16 }
        : { left, top: undefined, bottom: window.innerHeight - rect.top + 4, maxHeight: rect.top - 16 }
    )
    setActive(Math.max(0, options.findIndex((option) => option.value === value)))
    setOpen(true)
  }
  useEffect(() => {
    if (open) list.current?.focus()
  }, [open])
  useEffect(() => {
    list.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const choose = (option: MenuOption | undefined): void => {
    if (!option) return
    setOpen(false)
    button.current?.focus()
    onSelect(option.value)
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        className={cx('no-drag', triggerClass)}
      >
        {trigger(open)}
      </button>
      {open &&
        createPortal(
          <div
            ref={list}
            role="listbox"
            aria-label={label}
            tabIndex={-1}
            onKeyDown={(event) => {
              const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
              if (step) {
                event.preventDefault()
                setActive((index) => (index + step + options.length) % options.length)
              } else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                choose(options[active])
              } else if (event.key === 'Tab') setOpen(false)
            }}
            className="pop fixed z-60 flex flex-col overflow-y-auto rounded-lg border border-line-strong bg-raised p-1 shadow-pop outline-none"
            style={{ left: place.left, top: place.top, bottom: place.bottom, width, maxHeight: place.maxHeight }}
          >
            {options.map((option, index) => (
              <div
                key={option.value}
                role="option"
                aria-selected={option.value === value}
                data-active={index === active}
                onPointerMove={() => setActive(index)}
                onClick={() => choose(option)}
                className={cx(
                  'flex items-start gap-2 rounded-md px-2 py-1.5',
                  index === active && 'bg-hover',
                  option.tone === 'bad' && 'text-bad'
                )}
              >
                {option.icon && <option.icon size={14} strokeWidth={1.75} className="mt-[2.5px] shrink-0" aria-hidden />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{option.label}</span>
                  {option.description && <span className="block text-xs text-ink-3">{option.description}</span>}
                </span>
                {option.value === value && <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-accent" />}
              </div>
            ))}
            {footer}
          </div>,
          document.body
        )}
    </>
  )
}

export function Select({ id, value, options, onChange, label }: { id?: string; value: string; options: MenuOption[]; onChange: (value: string) => void; label: string }) {
  return (
    <div id={id}>
      <Menu
        label={label}
        options={options}
        value={value}
        onSelect={onChange}
        width={300}
        triggerClass="flex h-8 w-full items-center rounded-md border border-line-strong bg-surface px-2.5 text-left hover:bg-hover"
        trigger={() => (
          <>
            <span className="min-w-0 flex-1 truncate">{options.find((option) => option.value === value)?.label ?? value}</span>
            <span aria-hidden className="ml-2 size-1.5 -translate-y-px rotate-45 border-r-[1.5px] border-b-[1.5px] border-ink-3" />
          </>
        )}
      />
    </div>
  )
}

/** Open dialogs, the topmost last. Only that one answers the keyboard. */
const dialogStack: symbol[] = []
/** The page behind a dialog can be neither clicked nor reached by keyboard or screen reader. */
function updatePageInert(): void {
  document.getElementById('root')?.toggleAttribute('inert', dialogStack.length > 0)
}

/** Modal surface that traps focus and gives it back when closed. */
export function Dialog({ label, onClose, children, className }: { label: string; onClose: () => void; children: ReactNode; className?: string }) {
  const panel = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => {
    onCloseRef.current = onClose
  })
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const self = Symbol('dialog')
    dialogStack.push(self)
    updatePageInert()
    const focusable = (): HTMLElement[] => [
      ...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea, [tabindex="0"]') ?? [])
    ]
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus()
    // On the document, because focus falls back to the page when a focused button disappears.
    const onKey = (event: KeyboardEvent): void => {
      if (dialogStack.at(-1) !== self) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
      }
      if (event.key !== 'Tab') return
      const all = focusable()
      const edge = event.shiftKey ? all[0] : all.at(-1)
      if (document.activeElement === edge || !panel.current?.contains(document.activeElement)) {
        event.preventDefault()
        ;(event.shiftKey ? all.at(-1) : all[0])?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      dialogStack.splice(dialogStack.indexOf(self), 1)
      updatePageInert()
      previous?.focus()
    }
  }, [])
  return createPortal(
    <div
      className="no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={cx('pop relative max-h-full overflow-hidden rounded-lg border border-line-strong bg-surface shadow-pop outline-none', className)}
      >
        {children}
      </div>
    </div>,
    document.body
  )
}

export function DialogClose({ onClose }: { onClose: () => void }) {
  return <IconButton icon={X} label="Close" shortcut="Esc" onClick={onClose} className="absolute top-3 right-3" />
}

interface ConfirmProps {
  title: string
  body: string
  action: string
  onConfirm: () => void
  onClose: () => void
}
export function Confirm({ title, body, action, onConfirm, onClose }: ConfirmProps) {
  return (
    <Dialog label={title} onClose={onClose} className="w-96 p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-1.5 text-ink-2">{body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="danger"
          autoFocus
          onClick={() => {
            onClose()
            onConfirm()
          }}
        >
          {action}
        </Button>
      </div>
    </Dialog>
  )
}

/** Drag handle between two panes. `sign` is 1 when dragging right grows the pane. */
export function ResizeHandle({ width, min, max, sign, onChange, label }: { width: number; min: number; max: number; sign: 1 | -1; onChange: (width: number) => void; label: string }) {
  const clamp = (value: number): number => Math.round(Math.max(min, Math.min(max, value)))
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className="group relative z-10 -mx-[3px] w-[6px] shrink-0 cursor-col-resize outline-none"
      onKeyDown={(event) => {
        const step = { ArrowLeft: -24, ArrowRight: 24 }[event.key]
        if (step) onChange(clamp(width + step * sign))
      }}
      onPointerDown={(event) => {
        event.preventDefault()
        const handle = event.currentTarget
        const startX = event.clientX
        handle.setPointerCapture(event.pointerId)
        const move = (moved: PointerEvent): void => onChange(clamp(width + (moved.clientX - startX) * sign))
        handle.addEventListener('pointermove', move)
        handle.addEventListener('lostpointercapture', () => handle.removeEventListener('pointermove', move), { once: true })
      }}
    >
      <div className="mx-auto h-full w-px bg-line transition-colors group-hover:w-0.5 group-hover:bg-accent group-focus-visible:w-0.5 group-focus-visible:bg-accent group-active:bg-accent" />
    </div>
  )
}
