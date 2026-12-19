import {
  type ChangeEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  drawPost,
  formatObservationNumber,
  type PostSettings,
  type TextAlign,
  type VerticalPosition,
} from '../lib/renderPost'
import { supabase } from '../lib/supabase'
import { PhotoCredit, type PhotoResult } from './PhotoPicker'

interface InstagramEditorProps {
  ideaText: string
  selectedPhoto: PhotoResult | null
  onChangePhoto?: () => void
  pushedText?: { id: number; text: string } | null
}

const ACCENT_STORAGE_KEY = 'studio.accent'
const WORDMARK_STORAGE_KEY = 'studio.wordmark'
const DEFAULT_ACCENT = '#C9442B'
const CANVAS_WIDTH = 1080
const CANVAS_HEIGHT = 1350

function readStoredPreference(key: string, fallback: string): string {
  try {
    const value = window.localStorage.getItem(key)
    return value !== null ? value : fallback
  } catch {
    return fallback
  }
}

function writeStoredPreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Ignore storage errors (private mode / quota).
  }
}

function buildUnsplashRenderUrl(photo: PhotoResult): string {
  const base = photo.rawUrl || photo.regularUrl
  if (!base) return ''
  try {
    const parsed = new URL(base)
    parsed.searchParams.set('w', '2160')
    parsed.searchParams.set('h', '2700')
    parsed.searchParams.set('fit', 'crop')
    return parsed.toString()
  } catch {
    return base
  }
}

function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function loadImageElement(src: string, useAnonymousCors: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (useAnonymousCors) {
      img.crossOrigin = 'anonymous'
    }
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Failed to load photo.'))
    img.src = src
  })
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob)
        } else {
          reject(new Error('Canvas export failed.'))
        }
      }, 'image/png')
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Canvas export blocked.'))
    }
  })
}

function triggerDownload(blob: Blob, filename: string): void {
  const file = new File([blob], filename, { type: 'image/png' })
  const canShareFiles =
    typeof navigator.canShare === 'function' &&
    typeof navigator.share === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    navigator.canShare({ files: [file] })
  if (!canShareFiles) {
    triggerDownloadOnly(blob, filename)
    return
  }
  navigator.share({ files: [file] }).catch((err: unknown) => {
    if (err instanceof DOMException && err.name === 'AbortError') return
    triggerDownloadOnly(blob, filename)
  })
}

function triggerDownloadOnly(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function InstagramEditor({
  ideaText,
  selectedPhoto,
  onChangePhoto,
  pushedText,
}: InstagramEditorProps) {
  const [text, setText] = useState(ideaText)
  const [seenPushId, setSeenPushId] = useState<number | null>(pushedText?.id ?? null)
  if (pushedText && pushedText.id !== seenPushId) {
    setSeenPushId(pushedText.id)
    setText(pushedText.text)
  }
  const [align, setAlign] = useState<TextAlign>('left')
  const [verticalPosition, setVerticalPosition] = useState<VerticalPosition>('bottom')
  const [fontSize, setFontSize] = useState(64)
  const [overlayOpacity, setOverlayOpacity] = useState(0.45)
  const [zoom, setZoom] = useState(1)
  const [offsetX, setOffsetX] = useState(0)
  const [offsetY, setOffsetY] = useState(0)
  const [accentColor, setAccentColor] = useState(() =>
    readStoredPreference(ACCENT_STORAGE_KEY, DEFAULT_ACCENT),
  )
  const [observationNumber] = useState('001')
  const [wordmark, setWordmark] = useState(() =>
    readStoredPreference(WORDMARK_STORAGE_KEY, ''),
  )

  const [localPhotoUrl, setLocalPhotoUrl] = useState<string | null>(null)
  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null)
  const [loadingPhoto, setLoadingPhoto] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const localObjectUrlRef = useRef<string | null>(null)
  const dragStateRef = useRef<{
    pointerId: number
    lastX: number
    lastY: number
  } | null>(null)

  const activeUnsplashUrl = useMemo(() => {
    if (localPhotoUrl || !selectedPhoto) return ''
    return buildUnsplashRenderUrl(selectedPhoto)
  }, [localPhotoUrl, selectedPhoto])

  const usingLocalPhoto = localPhotoUrl !== null

  // Reset local photo override and pan/zoom when the user picks a new Unsplash photo.
  useEffect(() => {
    if (!selectedPhoto) return
    if (localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current)
      localObjectUrlRef.current = null
    }
    setLocalPhotoUrl(null)
    setZoom(1)
    setOffsetX(0)
    setOffsetY(0)
    setExportError(null)
  }, [selectedPhoto])

  // Clean up object URL on unmount.
  useEffect(() => {
    return () => {
      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current)
        localObjectUrlRef.current = null
      }
    }
  }, [])

  // Persist accent color and wordmark preferences.
  useEffect(() => {
    writeStoredPreference(ACCENT_STORAGE_KEY, accentColor)
  }, [accentColor])

  useEffect(() => {
    writeStoredPreference(WORDMARK_STORAGE_KEY, wordmark)
  }, [wordmark])

  // Load active photo (local object URL or Unsplash raw URL with crossOrigin="anonymous").
  useEffect(() => {
    const targetUrl = localPhotoUrl ?? activeUnsplashUrl
    if (!targetUrl) {
      setLoadedImage(null)
      setLoadingPhoto(false)
      setPhotoError(null)
      return
    }

    let cancelled = false
    setLoadingPhoto(true)
    setPhotoError(null)

    void loadImageElement(targetUrl, !localPhotoUrl)
      .then((img) => {
        if (!cancelled) {
          setLoadedImage(img)
          setLoadingPhoto(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadedImage(null)
          setLoadingPhoto(false)
          setPhotoError('Could not load the selected photo. Try another photo or upload your own.')
        }
      })

    return () => {
      cancelled = true
    }
  }, [activeUnsplashUrl, localPhotoUrl])

  const settings: PostSettings = useMemo(
    () => ({
      text,
      align,
      verticalPosition,
      fontSize,
      overlayOpacity,
      zoom,
      offsetX,
      offsetY,
      accentColor,
      observationNumber,
      wordmark,
    }),
    [
      accentColor,
      align,
      fontSize,
      observationNumber,
      offsetX,
      offsetY,
      overlayOpacity,
      text,
      verticalPosition,
      wordmark,
      zoom,
    ],
  )

  // Render live preview whenever settings or loaded image change.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    void drawPost(canvas, settings, loadedImage).catch(() => {
      if (!cancelled) {
        // Ignore transient render errors during rapid updates.
      }
    })
    return () => {
      cancelled = true
    }
  }, [loadedImage, settings])

  const handleLocalFileClick = useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  const handleLocalFileChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    if (localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current)
    }
    const objectUrl = URL.createObjectURL(file)
    localObjectUrlRef.current = objectUrl
    setLocalPhotoUrl(objectUrl)
    setZoom(1)
    setOffsetX(0)
    setOffsetY(0)
    setExportError(null)
  }, [])

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLCanvasElement>) => {
      if (!loadedImage) return
      event.currentTarget.setPointerCapture(event.pointerId)
      dragStateRef.current = {
        pointerId: event.pointerId,
        lastX: event.clientX,
        lastY: event.clientY,
      }
    },
    [loadedImage],
  )

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLCanvasElement>) => {
      const drag = dragStateRef.current
      const canvas = canvasRef.current
      if (!drag || drag.pointerId !== event.pointerId || !canvas || !loadedImage) return

      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return

      const deltaCanvasX = (event.clientX - drag.lastX) * (CANVAS_WIDTH / rect.width)
      const deltaCanvasY = (event.clientY - drag.lastY) * (CANVAS_HEIGHT / rect.height)
      drag.lastX = event.clientX
      drag.lastY = event.clientY

      const baseScale = Math.max(
        CANVAS_WIDTH / loadedImage.naturalWidth,
        CANVAS_HEIGHT / loadedImage.naturalHeight,
      )
      const scale = baseScale * clamp(zoom, 1, 3)
      const overflowX = Math.max(0, loadedImage.naturalWidth * scale - CANVAS_WIDTH)
      const overflowY = Math.max(0, loadedImage.naturalHeight * scale - CANVAS_HEIGHT)

      if (overflowX > 0) {
        setOffsetX((prev) => clamp(prev + deltaCanvasX / (overflowX / 2), -1, 1))
      }
      if (overflowY > 0) {
        setOffsetY((prev) => clamp(prev + deltaCanvasY / (overflowY / 2), -1, 1))
      }
    },
    [loadedImage, zoom],
  )

  const handlePointerUp = useCallback((event: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragStateRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const handleDownloadPng = useCallback(async () => {
    if (exporting) return
    setExporting(true)
    setExportError(null)

    const filename = `observation-${formatObservationNumber(observationNumber)}.png`

    try {
      const exportCanvas = document.createElement('canvas')
      exportCanvas.width = CANVAS_WIDTH
      exportCanvas.height = CANVAS_HEIGHT

      await drawPost(exportCanvas, settings, loadedImage)

      try {
        const blob = await canvasToPngBlob(exportCanvas)
        triggerDownload(blob, filename)
        return
      } catch {
        // Fallback if the browser blocked (tainted) the canvas: reload via /api/photos/image.
        if (!activeUnsplashUrl) {
          setExportError('Could not export PNG. Try reloading the photo.')
          return
        }
      }

      const {
        data: { session },
      } = await supabase.auth.getSession()
      const accessToken = session?.access_token
      if (!accessToken) {
        setExportError('Session expired. Please sign in again to export this photo.')
        return
      }

      const proxyResponse = await fetch(
        `/api/photos/image?url=${encodeURIComponent(activeUnsplashUrl)}`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      if (!proxyResponse.ok) {
        setExportError('Could not load photo for export. Try another photo or upload your own.')
        return
      }

      const imageBlob = await proxyResponse.blob()
      const proxyObjectUrl = URL.createObjectURL(imageBlob)
      try {
        const proxyImage = await loadImageElement(proxyObjectUrl, false)
        await drawPost(exportCanvas, settings, proxyImage)
        const exportedBlob = await canvasToPngBlob(exportCanvas)
        triggerDownload(exportedBlob, filename)
      } finally {
        URL.revokeObjectURL(proxyObjectUrl)
      }
    } catch {
      setExportError('Could not export PNG. Try another photo or upload your own.')
    } finally {
      setExporting(false)
    }
  }, [activeUnsplashUrl, exporting, loadedImage, observationNumber, settings])

  const wordCount = useMemo(() => countWords(text), [text])

  return (
    <div className="mt-8 border-t border-[#E7E2D8] pt-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="font-[Georgia,serif] text-base font-normal text-[#1C1917]">
            Post editor
          </h3>
          <p className="mt-1 text-xs text-[#78716C]">
            1080 × 1350 · Drag the photo in the preview to reposition
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {onChangePhoto && (
            <button
              type="button"
              onClick={onChangePhoto}
              className="border border-[#E7E2D8] bg-[#F5F1E9] px-3 py-1.5 text-xs text-[#1C1917] hover:border-[#1C1917] transition-colors cursor-pointer"
            >
              Change photo
            </button>
          )}
          <button
            type="button"
            onClick={handleLocalFileClick}
            className="border border-[#E7E2D8] bg-[#FAF7F2] px-3 py-1.5 text-xs text-[#1C1917] hover:border-[#1C1917] transition-colors cursor-pointer"
          >
            Use my own photo
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleLocalFileChange}
            className="hidden"
          />
        </div>
      </div>

      <div className="mt-6 flex flex-col gap-8 lg:flex-row lg:items-start">
        {/* Left: Live 4:5 Canvas Preview */}
        <div className="shrink-0 lg:w-auto">
          <div className="relative mx-auto aspect-[4/5] max-h-[70vh] w-full max-w-[56vh] overflow-hidden border border-[#E7E2D8] bg-[#141210] lg:mx-0">
            <canvas
              ref={canvasRef}
              width={CANVAS_WIDTH}
              height={CANVAS_HEIGHT}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={`block h-full w-full touch-none ${
                loadedImage ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
              }`}
            />
            {loadingPhoto && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#141210]/70 text-xs tracking-wide text-[#F4F1EA]">
                Loading photo...
              </div>
            )}
          </div>

          {photoError && (
            <p role="alert" className="mt-3 text-sm text-[#991B1B]">
              {photoError}
            </p>
          )}

          {!usingLocalPhoto && selectedPhoto && (
            <div className="mt-4">
              <PhotoCredit photo={selectedPhoto} />
            </div>
          )}
        </div>

        {/* Right: Controls */}
        <div className="flex-1 space-y-5">
          {/* Post Text */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="ig-post-text"
                className="text-xs uppercase tracking-wider text-[#78716C]"
              >
                Post text
              </label>
              <span className="text-xs text-[#78716C]">
                {wordCount} {wordCount === 1 ? 'word' : 'words'}
              </span>
            </div>
            <textarea
              id="ig-post-text"
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Write your observation..."
              className="w-full resize-y border border-[#E7E2D8] bg-[#FAF7F2] p-3 font-[Georgia,serif] text-base leading-relaxed text-[#1C1917] placeholder:text-[#A8A29E] focus:border-[#1C1917] focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[#78716C]">
                Wrap a phrase in *asterisks* to highlight it
              </span>
              {wordCount > 40 && (
                <span className="text-[#92400E]">
                  Long for one image, consider a carousel later
                </span>
              )}
            </div>
          </div>

          {/* Alignment & Vertical Position */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="block text-xs uppercase tracking-wider text-[#78716C]">
                Alignment
              </span>
              <div className="flex border border-[#E7E2D8] bg-[#FAF7F2]">
                {(['left', 'center'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setAlign(option)}
                    className={`flex-1 py-1.5 text-xs capitalize transition-colors cursor-pointer ${
                      align === option
                        ? 'bg-[#1C1917] text-[#FAF7F2]'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs uppercase tracking-wider text-[#78716C]">
                Vertical position
              </span>
              <div className="flex border border-[#E7E2D8] bg-[#FAF7F2]">
                {(['top', 'middle', 'bottom'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setVerticalPosition(option)}
                    className={`flex-1 py-1.5 text-xs capitalize transition-colors cursor-pointer ${
                      verticalPosition === option
                        ? 'bg-[#1C1917] text-[#FAF7F2]'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Sliders */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="flex justify-between text-xs text-[#57534E]">
                <span>Font size</span>
                <span>{fontSize} px</span>
              </span>
              <input
                type="range"
                min={40}
                max={110}
                step={1}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-full accent-[#1C1917]"
              />
            </label>

            <label className="block space-y-1">
              <span className="flex justify-between text-xs text-[#57534E]">
                <span>Overlay darkness</span>
                <span>{Math.round(overlayOpacity * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={0.8}
                step={0.05}
                value={overlayOpacity}
                onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                className="w-full accent-[#1C1917]"
              />
            </label>

            <label className="block space-y-1">
              <span className="flex justify-between text-xs text-[#57534E]">
                <span>Photo zoom</span>
                <span>{zoom.toFixed(2)}×</span>
              </span>
              <input
                type="range"
                min={1}
                max={3}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="w-full accent-[#1C1917]"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="flex justify-between text-xs text-[#57534E]">
                  <span>Photo X</span>
                  <span>{Math.round(offsetX * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.01}
                  value={offsetX}
                  onChange={(e) => setOffsetX(Number(e.target.value))}
                  className="w-full accent-[#1C1917]"
                />
              </label>

              <label className="block space-y-1">
                <span className="flex justify-between text-xs text-[#57534E]">
                  <span>Photo Y</span>
                  <span>{Math.round(offsetY * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.01}
                  value={offsetY}
                  onChange={(e) => setOffsetY(Number(e.target.value))}
                  className="w-full accent-[#1C1917]"
                />
              </label>
            </div>
          </div>

          {/* Accent, Observation Number, Wordmark */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <label className="block space-y-1.5">
              <span className="block text-xs uppercase tracking-wider text-[#78716C]">
                Accent color
              </span>
              <div className="flex items-center gap-2 border border-[#E7E2D8] bg-[#FAF7F2] px-2.5 py-1.5">
                <input
                  type="color"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                  className="h-6 w-8 cursor-pointer border-0 bg-transparent p-0"
                />
                <span className="font-mono text-xs text-[#57534E]">
                  {accentColor.toUpperCase()}
                </span>
              </div>
            </label>

            <label className="block space-y-1.5">
              <span className="block text-xs uppercase tracking-wider text-[#78716C]">
                Wordmark
              </span>
              <input
                type="text"
                value={wordmark}
                onChange={(e) => setWordmark(e.target.value)}
                placeholder="Optional"
                maxLength={32}
                className="w-full border border-[#E7E2D8] bg-[#FAF7F2] px-3 py-1.5 font-mono text-sm text-[#1C1917] placeholder:text-[#A8A29E] focus:border-[#1C1917] focus:outline-none"
              />
            </label>
          </div>

          {/* Export */}
          <div className="pt-2">
            <button
              type="button"
              onClick={() => void handleDownloadPng()}
              disabled={exporting || loadingPhoto}
              className="bg-[#1C1917] px-5 py-2.5 text-sm tracking-wide text-[#FAF7F2] hover:bg-[#292524] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {exporting ? 'Exporting PNG...' : 'Save or share PNG'}
            </button>

            {exportError && (
              <p role="alert" className="mt-2 text-sm text-[#991B1B]">
                {exportError}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
