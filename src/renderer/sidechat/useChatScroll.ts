import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { atBottom } from '../../core'

/** Follow new streaming output until the reader scrolls up; returning to the bottom resumes it. */
export function useChatScroll(sessionId: string | null, output: string, active: boolean) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [following, setFollowing] = useState(true)
  const followingNow = useRef(true)
  const lastTop = useRef(0)
  const lastClientHeight = useRef(0)
  const lastScrollHeight = useRef(0)

  const recordMetrics = useCallback((el: HTMLDivElement) => {
    lastTop.current = el.scrollTop
    lastClientHeight.current = el.clientHeight
    lastScrollHeight.current = el.scrollHeight
  }, [])

  const didUserScrollUp = useCallback((el: HTMLDivElement): boolean => {
    // When the composer shrinks (clientHeight grows) or an inline block collapses
    // (scrollHeight shrinks), the browser clamps scrollTop downward even though
    // the reader did not scroll up. Subtract that layout clamp slack before
    // concluding the user scrolled upward.
    const clientGrowth = Math.max(0, el.clientHeight - lastClientHeight.current)
    const contentShrink = Math.max(0, lastScrollHeight.current - el.scrollHeight)
    const layoutClampSlack = clientGrowth + contentShrink
    return el.scrollTop < lastTop.current - layoutClampSlack - 1 && !atBottom(el, 2)
  }, [])

  const follow = useCallback((next: boolean) => {
    followingNow.current = next
    setFollowing(next)
  }, [])

  const onScroll = useCallback(() => {
    const el = scroller.current
    if (!active || !el) return
    if (didUserScrollUp(el)) follow(false)
    else if (!followingNow.current && atBottom(el, 2)) follow(true)
    recordMetrics(el)
  }, [active, didUserScrollUp, follow, recordMetrics])

  const scrollLatest = useCallback(() => {
    const el = scroller.current
    if (!active || !el || !followingNow.current) return
    if (didUserScrollUp(el)) {
      recordMetrics(el)
      follow(false)
      return
    }
    el.scrollTop = el.scrollHeight
    recordMetrics(el)
  }, [active, didUserScrollUp, follow, recordMetrics])

  const jumpToLatest = useCallback(() => {
    const el = scroller.current
    if (!active || !el) return
    follow(true)
    el.scrollTop = el.scrollHeight
    recordMetrics(el)
  }, [active, follow, recordMetrics])

  useLayoutEffect(() => {
    follow(true)
    const el = scroller.current
    if (el) recordMetrics(el)
  }, [sessionId, follow, recordMetrics])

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
