import { useEffect, useState } from 'react'
import type { AppUpdateInfo } from '@shared/types'

/** Live app update state kept in sync by main-process broadcasts; null until first read or unavailable. */
export function useAppUpdate(): AppUpdateInfo | null {
  const [info, setInfo] = useState<AppUpdateInfo | null>(null)
  useEffect(() => {
    const appApi = window.piframe?.app
    if (!appApi || typeof appApi.getUpdate !== 'function') return
    let alive = true
    void appApi
      .getUpdate()
      .then((next) => {
        if (alive) setInfo(next)
      })
      .catch(() => undefined)
    const off =
      typeof appApi.onUpdateChanged === 'function'
        ? appApi.onUpdateChanged((next) => {
            if (alive) setInfo(next)
          })
        : () => {}
    return () => {
      alive = false
      off()
    }
  }, [])
  return info
}

/** Formats a byte size as a rounded megabyte label, e.g. "142 MB". */
export function formatDownloadSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`
}
