import { useEffect, useLayoutEffect, useRef } from 'react'
import { visitNodes } from '../../core/course-document'
import type { CourseManifest } from '../../shared/types'
import {
  captureMotion,
  motionAllowed,
  playMotion,
  previewText,
  type MotionSnapshot
} from './motion'

function changedOutline(before: CourseManifest, after: CourseManifest): Set<string> {
  const fields = (manifest: CourseManifest): Map<string, string> => {
    const result = new Map<string, string>()
    visitNodes(manifest, (node) =>
      result.set(
        String(node.nodeId),
        JSON.stringify({ ...node, lessons: undefined, blocks: undefined, flashcards: undefined })
      )
    )
    for (const mod of manifest.modules) {
      if (mod.type !== 'project') {
        for (const lesson of mod.lessons) result.set(lesson.nodeId!, JSON.stringify(lesson))
      }
    }
    return result
  }
  const old = fields(before)
  return new Set(
    [...fields(after)].filter(([id, val]) => old.get(id) !== val).map(([id]) => id)
  )
}

export function useAuthoringMotion(
  manifest: CourseManifest | null,
  selected: string | null,
  mode: 'manual' | 'ai'
) {
  const previewRef = useRef<HTMLElement>(null)
  const outlineRef = useRef<HTMLDivElement>(null)
  const pending = useRef<{
    snapshot: MotionSnapshot
    changed: Set<string>
    selected: string | null
  } | null>(null)
  const clear = useRef<(() => void) | null>(null)
  const state = useRef({ mode, selected })
  state.current = { mode, selected }
  const cancel = (): void => {
    clear.current?.()
    clear.current = null
  }

  const prepare = (before: CourseManifest, after: CourseManifest, aiUpdate: boolean): void => {
    cancel()
    if (
      !aiUpdate ||
      state.current.mode !== 'ai' ||
      !motionAllowed() ||
      !previewRef.current ||
      !outlineRef.current
    ) {
      pending.current = null
      return
    }
    pending.current = {
      snapshot: pending.current?.snapshot ?? captureMotion(previewRef.current, outlineRef.current),
      changed: new Set([...(pending.current?.changed ?? []), ...changedOutline(before, after)]),
      selected: pending.current ? pending.current.selected : state.current.selected
    }
  }

  useLayoutEffect(() => {
    const update = pending.current
    pending.current = null
    cancel()
    if (update && mode === 'ai' && motionAllowed() && previewRef.current && outlineRef.current) {
      const play = (): (() => void) =>
        playMotion(
          update.snapshot,
          previewRef.current!,
          outlineRef.current!,
          update.changed,
          update.selected === selected
        )
      let stop = play()
      const text = previewText(previewRef.current)
      const frame = window.requestAnimationFrame(() => {
        if (
          state.current.mode !== mode ||
          state.current.selected !== selected ||
          !motionAllowed() ||
          !previewRef.current ||
          !outlineRef.current
        ) {
          stop()
          return
        }
        if (previewText(previewRef.current) !== text) {
          stop()
          stop = play()
        }
      })
      clear.current = () => {
        window.cancelAnimationFrame(frame)
        stop()
      }
    }
  }, [manifest, selected, mode])

  useEffect(() => {
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const stop = (): void => {
      pending.current = null
      cancel()
    }
    preference?.addEventListener('change', stop)
    window.addEventListener('resize', stop)
    return () => {
      preference?.removeEventListener('change', stop)
      window.removeEventListener('resize', stop)
      stop()
    }
  }, [])

  return { previewRef, outlineRef, prepare }
}
