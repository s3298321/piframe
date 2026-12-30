import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type RefObject
} from 'react'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import { Dialog, IconButton } from '@piframe/ui/react'
import { ALLOWED_IMAGE_EXTENSIONS } from '../../shared/types'
import type { DietRpcClient } from '../rpc-client'
import { isWorkspaceInert } from './InventoryItemDialog'

const ALLOWED_EXT_SET = new Set<string>(ALLOWED_IMAGE_EXTENSIONS)
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i
const SAFE_LINK_HREF_RE = /^(?:https?:\/\/|mailto:|#)/i

function isSafeImageSegment(raw: string): string | null {
  let candidate = raw.trim().replace(/^\.\//, '')
  if (!candidate || candidate.includes('\0') || candidate.includes('\\')) return null
  if (candidate.includes('?') || candidate.includes('#')) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(candidate)
  } catch {
    return null
  }
  decoded = decoded.replace(/^\.\//, '')
  if (!decoded || decoded.includes('\0') || decoded.includes('\\')) return null
  for (const variant of [candidate, decoded]) {
    const parts = variant.split('/')
    if (parts.length !== 2 || parts[0] !== 'images') return null
    const filename = parts[1]
    if (!filename || filename === '.' || filename === '..' || filename.startsWith('.')) return null
    const dotIdx = filename.lastIndexOf('.')
    if (dotIdx <= 0) return null
    const ext = filename.slice(dotIdx).toLowerCase()
    if (!ALLOWED_EXT_SET.has(ext)) return null
  }
  return decoded
}

function createMarkdownRenderer(): ReturnType<typeof MarkdownIt> {
  const md = MarkdownIt({
    html: false,
    linkify: false,
    breaks: true
  })

  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx]
    const rawSrc = String(token.attrGet('src') ?? '')
    const alt = token.content || ''
    const escapedAlt = md.utils.escapeHtml(alt)
    const safePath = isSafeImageSegment(rawSrc)
    if (!safePath) {
      const label = escapedAlt ? `Image blocked: ${escapedAlt}` : 'External or invalid image blocked'
      return `<span class="diet-md-img-blocked" role="img" aria-label="${label}">${label}</span>`
    }
    const escapedPath = md.utils.escapeHtml(safePath)
    return `<img class="diet-md-img" data-diet-image="${escapedPath}" alt="${escapedAlt}" loading="lazy" />`
  }

  return md
}

const markdownRenderer = createMarkdownRenderer()

function sanitizeRenderedMarkdown(markdown: string): string {
  const rawHtml = markdownRenderer.render(markdown)
  const clean = DOMPurify.sanitize(rawHtml, {
    ADD_ATTR: ['data-diet-image', 'loading', 'role', 'aria-label'],
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'srcset']
  })

  // Strip any unexpected src attributes on <img> and restrict <a href> strictly
  // on a detached document so no external request or javascript: URI can survive.
  const parser = new DOMParser()
  const doc = parser.parseFromString(clean, 'text/html')

  for (const img of Array.from(doc.querySelectorAll('img'))) {
    img.removeAttribute('src')
    const relPath = img.getAttribute('data-diet-image')
    if (!relPath || !isSafeImageSegment(relPath)) {
      const alt = img.getAttribute('alt') ?? ''
      const fallback = doc.createElement('span')
      fallback.className = 'diet-md-img-blocked'
      fallback.textContent = alt ? `Image blocked: ${alt}` : 'External or invalid image blocked'
      img.replaceWith(fallback)
    }
  }

  for (const anchor of Array.from(doc.querySelectorAll('a'))) {
    const href = anchor.getAttribute('href')?.trim() ?? ''
    if (!href || !SAFE_LINK_HREF_RE.test(href)) {
      anchor.removeAttribute('href')
    } else if (/^https?:\/\//i.test(href)) {
      anchor.setAttribute('rel', 'noopener noreferrer')
    }
  }

  return doc.body.innerHTML
}

export interface MarkdownBodyProps {
  recipeId: string
  markdown: string
  rpcClient: DietRpcClient
  onOpenExternal: (url: string) => Promise<void>
  cacheKey: string
  containerRef: RefObject<HTMLDivElement | null>
  isActive?: boolean
}

interface LightboxImage {
  dataUrl: string
  alt: string
  imagePath: string
}

export function MarkdownBody({
  recipeId,
  markdown,
  rpcClient,
  onOpenExternal,
  cacheKey,
  containerRef,
  isActive = true
}: MarkdownBodyProps): JSX.Element {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const cacheRef = useRef<Map<string, string>>(new Map())
  const cacheVersionRef = useRef<string>('')
  const [resolvedImages, setResolvedImages] = useState<Record<string, string>>({})
  const [failedPaths, setFailedPaths] = useState<Set<string>>(() => new Set())
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null)

  const sanitizedHtml = useMemo(() => sanitizeRenderedMarkdown(markdown), [markdown])

  const referencedPaths = useMemo(() => {
    const parser = new DOMParser()
    const doc = parser.parseFromString(sanitizedHtml, 'text/html')
    const seen = new Set<string>()
    for (const img of Array.from(doc.querySelectorAll('img[data-diet-image]'))) {
      const p = img.getAttribute('data-diet-image')
      if (p && isSafeImageSegment(p)) {
        seen.add(p)
      }
    }
    return Array.from(seen)
  }, [sanitizedHtml])

  useEffect(() => {
    const scopeKey = `${recipeId}::${cacheKey}`
    if (cacheVersionRef.current !== scopeKey) {
      cacheVersionRef.current = scopeKey
      cacheRef.current.clear()
      setResolvedImages({})
      setFailedPaths(new Set())
    }
  }, [recipeId, cacheKey])

  useEffect(() => {
    if (referencedPaths.length === 0) return
    let active = true
    const scopePrefix = `${recipeId}::${cacheKey}::`

    for (const imagePath of referencedPaths) {
      const fullKey = `${scopePrefix}${imagePath}`
      const cached = cacheRef.current.get(fullKey)
      if (cached) {
        setResolvedImages((prev) => (prev[imagePath] === cached ? prev : { ...prev, [imagePath]: cached }))
        continue
      }

      void rpcClient
        .readRecipeImage(recipeId, imagePath)
        .then((res) => {
          if (!active) return
          if (!SAFE_DATA_IMAGE_RE.test(res.dataUrl)) {
            setFailedPaths((prev) => {
              const next = new Set(prev)
              next.add(imagePath)
              return next
            })
            return
          }
          cacheRef.current.set(fullKey, res.dataUrl)
          setResolvedImages((prev) =>
            prev[imagePath] === res.dataUrl ? prev : { ...prev, [imagePath]: res.dataUrl }
          )
        })
        .catch(() => {
          if (!active) return
          setFailedPaths((prev) => {
            const next = new Set(prev)
            next.add(imagePath)
            return next
          })
        })
    }

    return () => {
      active = false
    }
  }, [recipeId, cacheKey, referencedPaths, rpcClient])

  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.innerHTML = sanitizedHtml
  }, [sanitizedHtml])

  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    for (const img of Array.from(el.querySelectorAll<HTMLImageElement>('img[data-diet-image]'))) {
      const imagePath = img.getAttribute('data-diet-image')
      if (!imagePath) continue
      const dataUrl = resolvedImages[imagePath]
      if (dataUrl && SAFE_DATA_IMAGE_RE.test(dataUrl)) {
        img.setAttribute('src', dataUrl)
        img.dataset.dietImageState = 'loaded'
        img.setAttribute('role', 'button')
        img.setAttribute('tabindex', '0')
        img.setAttribute('title', 'Click to zoom')
      } else if (failedPaths.has(imagePath)) {
        img.removeAttribute('src')
        img.dataset.dietImageState = 'error'
        img.setAttribute('title', `Could not load ${imagePath}`)
      }
    }
  }, [sanitizedHtml, resolvedImages, failedPaths])

  useEffect(() => {
    if (!isActive) {
      setLightbox(null)
    }
  }, [isActive])

  const openLightboxForImg = (img: HTMLImageElement): void => {
    if (isWorkspaceInert(containerRef.current)) return
    const imagePath = img.getAttribute('data-diet-image')
    const dataUrl = imagePath ? resolvedImages[imagePath] : undefined
    if (!imagePath || !dataUrl || !SAFE_DATA_IMAGE_RE.test(dataUrl)) return
    setLightbox({
      dataUrl,
      alt: img.getAttribute('alt') || imagePath,
      imagePath
    })
  }

  const handleCloseLightbox = (): void => {
    if (isWorkspaceInert(containerRef.current)) return
    setLightbox(null)
  }

  return (
    <>
      <div
        ref={bodyRef}
        className="diet-markdown"
        onClick={(event) => {
          const target = event.target as HTMLElement | null
          if (!target) return
          const anchor = target.closest('a[href]') as HTMLAnchorElement | null
          if (anchor) {
            const href = anchor.getAttribute('href') ?? ''
            if (/^https?:\/\//i.test(href)) {
              event.preventDefault()
              void onOpenExternal(href)
            }
            return
          }
          const img = target.closest('img[data-diet-image]') as HTMLImageElement | null
          if (img) {
            openLightboxForImg(img)
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          const target = event.target as HTMLElement | null
          const img = target?.closest('img[data-diet-image]') as HTMLImageElement | null
          if (img) {
            event.preventDefault()
            openLightboxForImg(img)
          }
        }}
      />

      {isActive && lightbox && (
        <Dialog
          open
          size="lg"
          ariaLabel={lightbox.alt}
          className="diet-lightbox-dialog"
          onClose={handleCloseLightbox}
        >
          <div className="diet-lightbox-header">
            <span className="diet-lightbox-title">{lightbox.alt}</span>
            <IconButton
              icon="close"
              size="sm"
              aria-label="Close image preview"
              onClick={handleCloseLightbox}
            />
          </div>
          <div className="diet-lightbox-body">
            <img
              src={lightbox.dataUrl}
              alt={lightbox.alt}
              className="diet-lightbox-img"
            />
          </div>
        </Dialog>
      )}
    </>
  )
}
