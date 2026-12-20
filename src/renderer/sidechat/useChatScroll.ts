import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { atBottom } from '../../core'

/** Follow new streaming output until the reader scrolls up; returning to the bottom resumes it. */
export function useChatScroll(sessionId: string | null, output: string, active: boolean) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [following, setFollowing] = useState(true)
  const followingNow = useRef(true)
  const lastTop = useRef(0)

  const follow = useCallback((next: boolean) => {
    followingNow.current = next
    setFollowing(next)
  }, [])

  const onScroll = useCallback(() => {
    const el = scroller.current
    if (!active || !el) return
    if (el.scrollTop < lastTop.current && !atBottom(el, 2)) follow(false)
    else if (!followingNow.current && atBottom(el, 2)) follow(true)
    lastTop.current = el.scrollTop
  }, [active, follow])

  const scrollLatest = useCallback(() => {
    const el = scroller.current
    if (!active || !el || !followingNow.current) return
    if (el.scrollTop < lastTop.current && !atBottom(el, 2)) {
      lastTop.current = el.scrollTop
      follow(false)
      return
    }
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
  }, [active, follow])

  const jumpToLatest = useCallback(() => {
    const el = scroller.current
    if (!active || !el) return
    follow(true)
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
  }, [active, follow])

  useLayoutEffect(() => {
    follow(true)
    lastTop.current = scroller.current?.scrollTop ?? 0
  }, [sessionId, follow])

  useLayoutEffect(() => {
    scrollLatest()
  }, [sessionId, output, scrollLatest])

  useLayoutEffect(() => {
    if (!active || !scroller.current || !content.current) return
    const observer = new ResizeObserver(scrollLatest)
    observer.observe(scroller.current)
    observer.observe(content.current)
    return () => observer.disconnect()
  }, [active, scrollLatest])

  return { scroller, content, following, onScroll, jumpToLatest }
}
