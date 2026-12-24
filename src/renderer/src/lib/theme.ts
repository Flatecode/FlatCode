import { useEffect, useSyncExternalStore } from 'react'
import { api } from './api'
import { useApp } from './store'

const query = window.matchMedia('(prefers-color-scheme: dark)')

export function useDark(): boolean {
  const theme = useApp((state) => state.settings.theme)
  const system = useSyncExternalStore(
    (notify) => {
      query.addEventListener('change', notify)
      return () => query.removeEventListener('change', notify)
    },
    () => query.matches
  )
  return theme === 'system' ? system : theme === 'dark'
}

export function useApplyTheme(): void {
  const dark = useDark()
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    void api('app:set-title-bar', { dark }).catch(() => undefined)
  }, [dark])
}
// Avoids a flash of the wrong theme before settings arrive.
document.documentElement.dataset.theme = query.matches ? 'dark' : 'light'
