/** Three flat slabs that form an F. */
export function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
      <path fill="currentColor" d="M4 3h17l-3.2 5H4z" />
      <path fill="var(--accent)" d="M4 9.5h11.5l-3.2 5H4z" />
      <path fill="currentColor" d="M4 16h5l-3.2 5H4z" />
    </svg>
  )
}
