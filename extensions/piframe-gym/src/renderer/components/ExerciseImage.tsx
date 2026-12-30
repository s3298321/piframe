import { useEffect, useState, type JSX } from 'react'
import { Button, Dialog } from '@piframe/ui/react'
import type { Exercise } from '../../shared/types'
import type { GymRpcClient } from '../rpc-client'

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i
export const MAX_EXERCISE_IMAGE_BYTES = 10 * 1024 * 1024

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif'
}

const ALLOWED_EXT_RE = /\.(png|jpe?g|webp|gif)$/i

const imageDataUrlCache = new Map<string, string>()

export function cacheKeyForExerciseImage(
  exercise: Pick<Exercise, 'id' | 'imagePath' | 'updatedAt'>
): string {
  return `${exercise.id}::${exercise.imagePath ?? ''}::${exercise.updatedAt}`
}

export function primeExerciseImageCache(
  exercise: Pick<Exercise, 'id' | 'imagePath' | 'updatedAt'>,
  dataUrl: string
): void {
  if (!exercise.imagePath || !SAFE_DATA_IMAGE_RE.test(dataUrl)) return
  imageDataUrlCache.set(cacheKeyForExerciseImage(exercise), dataUrl)
}

export function resolveUploadFilename(file: File): string | null {
  if (file.type === 'image/svg+xml') return null
  const name = file.name?.trim() || ''
  if (ALLOWED_EXT_RE.test(name)) return name
  const ext = EXT_BY_MIME[file.type.toLowerCase()]
  if (!ext) return null
  return `exercise${ext}`
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Failed to read image file'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image file'))
    reader.readAsDataURL(file)
  })
}

export interface ExerciseImageProps {
  exercise: Pick<Exercise, 'id' | 'name' | 'imagePath' | 'updatedAt'>
  rpcClient: GymRpcClient
  className?: string
  clickable?: boolean
}

export function ExerciseImage({
  exercise,
  rpcClient,
  className = 'gym-exercise-thumb',
  clickable = true
}: ExerciseImageProps): JSX.Element | null {
  const key = exercise.imagePath ? cacheKeyForExerciseImage(exercise) : null
  const [dataUrl, setDataUrl] = useState<string | null>(() =>
    key ? (imageDataUrlCache.get(key) ?? null) : null
  )
  const [lightboxOpen, setLightboxOpen] = useState(false)

  useEffect(() => {
    if (!key || !exercise.imagePath) {
      setDataUrl(null)
      return
    }
    const cached = imageDataUrlCache.get(key)
    if (cached) {
      setDataUrl(cached)
      return
    }
    let active = true
    void rpcClient
      .readExerciseImage(exercise.id)
      .then((res) => {
        if (!active) return
        if (res && SAFE_DATA_IMAGE_RE.test(res.dataUrl)) {
          imageDataUrlCache.set(key, res.dataUrl)
          setDataUrl(res.dataUrl)
        } else {
          setDataUrl(null)
        }
      })
      .catch(() => {
        if (active) setDataUrl(null)
      })
    return () => {
      active = false
    }
  }, [key, exercise.id, exercise.imagePath, rpcClient])

  if (!exercise.imagePath || !dataUrl) return null

  const imgEl = <img src={dataUrl} alt={exercise.name} className={className} />

  if (!clickable) {
    return imgEl
  }

  return (
    <>
      <button
        type="button"
        className="gym-exercise-thumb-btn"
        aria-label={`View ${exercise.name} image`}
        onClick={() => setLightboxOpen(true)}
      >
        {imgEl}
      </button>

      <Dialog
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        size="md"
        ariaLabel={`${exercise.name} image`}
        className="gym-dialog pf-sheet-controls"
      >
        <h2 className="pf-dialog-title">{exercise.name}</h2>
        <div className="gym-lightbox-body">
          <img src={dataUrl} alt={exercise.name} className="gym-lightbox-img" />
        </div>
        <div className="pf-dialog-actions">
          <Button variant="ghost" onClick={() => setLightboxOpen(false)}>
            Close
          </Button>
        </div>
      </Dialog>
    </>
  )
}
