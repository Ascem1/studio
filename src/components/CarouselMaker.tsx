import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { runAi } from '../lib/ai'
import { drawPost, type PostSettings } from '../lib/renderPost'
import type { PhotoResult } from './PhotoPicker'

interface CarouselMakerProps {
  ideaText: string
  selectedPhoto: PhotoResult | null
}

const ACCENT_KEY = 'studio.accent'
const WORDMARK_KEY = 'studio.wordmark'
const DEFAULT_ACCENT = '#C9442B'
const MAX_SLIDES = 10

const buttonClass =
  'cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-sm text-[#E9E4D8] hover:border-[#2F7A8F] disabled:cursor-not-allowed disabled:opacity-50'
const primaryClass =
  'cursor-pointer border border-[#2F7A8F] bg-[#2F7A8F] px-5 py-2 text-sm text-white hover:bg-[#3C8DA3] disabled:cursor-not-allowed disabled:opacity-50'

function readPref(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

function photoRenderUrl(photo: PhotoResult): string {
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

function loadImage(src: string, anonymous: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (anonymous) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Failed to load photo.'))
    img.src = src
  })
}

function splitSlides(raw: string): string[] {
  return raw
    .replace(/\r\n/g, '\n')
    .split(/\n\s*-{3,}\s*\n/)
    .map((slide) => slide.replace(/^\s*-{3,}\s*/, '').trim())
    .filter((slide) => slide.length > 0)
    .slice(0, MAX_SLIDES)
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Canvas export failed.'))
      }, 'image/png')
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Canvas export failed.'))
    }
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function CarouselMaker({ ideaText, selectedPhoto }: CarouselMakerProps) {
  const [slides, setSlides] = useState<string[]>([])
  const [current, setCurrent] = useState(0)
  const [generating, setGenerating] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [photoImage, setPhotoImage] = useState<HTMLImageElement | null>(null)
  const [exporting, setExporting] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const accent = readPref(ACCENT_KEY, DEFAULT_ACCENT)
  const wordmark = readPref(WORDMARK_KEY, '')
  const photoUrl = selectedPhoto ? photoRenderUrl(selectedPhoto) : ''

  useEffect(() => {
    if (!photoUrl) return
    let cancelled = false
    loadImage(photoUrl, true)
      .then((img) => {
        if (!cancelled) setPhotoImage(img)
      })
      .catch(() => {
        if (!cancelled) setPhotoImage(null)
      })
    return () => {
      cancelled = true
    }
  }, [photoUrl])

  const activeImage = photoUrl ? photoImage : null

  const settingsFor = useCallback(
    (index: number, total: number, text: string): PostSettings => {
      const edge = index === 0 || index === total - 1
      return {
        text,
        align: 'left',
        verticalPosition: edge ? 'bottom' : 'middle',
        fontSize: index === 0 ? 76 : edge ? 68 : 60,
        overlayOpacity: 0.45,
        zoom: 1,
        offsetX: 0,
        offsetY: 0,
        accentColor: accent,
        observationNumber: '001',
        wordmark,
      }
    },
    [accent, wordmark],
  )

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || slides.length === 0) return
    const index = Math.min(current, slides.length - 1)
    const edge = index === 0 || index === slides.length - 1
    void drawPost(canvas, settingsFor(index, slides.length, slides[index]), edge ? activeImage : null)
  }, [slides, current, activeImage, settingsFor])

  const generate = useCallback(async () => {
    const source = ideaText.trim()
    if (generating || source.length === 0) return
    setConfirming(false)
    setGenerating(true)
    setError(null)
    setNote(null)
    const result = await runAi('carousel', source)
    setGenerating(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    const parsed = splitSlides(result.edited)
    if (parsed.length < 2) {
      setError('The AI did not split this into slides. Try again, or use a longer text.')
      return
    }
    setSlides(parsed)
    setCurrent(0)
  }, [ideaText, generating])

  const handleCreateClick = useCallback(() => {
    if (slides.length > 0 && !confirming) {
      setConfirming(true)
      return
    }
    void generate()
  }, [slides.length, confirming, generate])

  const updateSlide = useCallback(
    (value: string) => {
      setSlides((previous) => previous.map((slide, i) => (i === current ? value : slide)))
    },
    [current],
  )

  const removeSlide = useCallback(() => {
    setSlides((previous) => (previous.length > 2 ? previous.filter((_, i) => i !== current) : previous))
    setCurrent((index) => Math.max(0, Math.min(index, slides.length - 2)))
  }, [current, slides.length])

  const addSlide = useCallback(() => {
    if (slides.length >= MAX_SLIDES) return
    setSlides((previous) => [
      ...previous.slice(0, current + 1),
      'New slide',
      ...previous.slice(current + 1),
    ])
    setCurrent(current + 1)
  }, [slides.length, current])

  const renderAll = useCallback(
    async (image: HTMLImageElement | null): Promise<Blob[]> => {
      const canvas = document.createElement('canvas')
      const blobs: Blob[] = []
      for (let i = 0; i < slides.length; i += 1) {
        const edge = i === 0 || i === slides.length - 1
        await drawPost(canvas, settingsFor(i, slides.length, slides[i]), edge ? image : null)
        blobs.push(await canvasToBlob(canvas))
      }
      return blobs
    },
    [slides, settingsFor],
  )

  const handleExport = useCallback(async () => {
    if (exporting || slides.length === 0) return
    setExporting(true)
    setError(null)
    setNote(null)
    try {
      let blobs: Blob[]
      try {
        blobs = await renderAll(activeImage)
      } catch {
        if (!photoUrl) throw new Error('export')
        const {
          data: { session },
        } = await supabase.auth.getSession()
        const token = session?.access_token
        if (!token) throw new Error('Session expired. Please sign in again.')
        const response = await fetch(`/api/photos/image?url=${encodeURIComponent(photoUrl)}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (!response.ok) throw new Error('Could not load the photo for export.')
        const objectUrl = URL.createObjectURL(await response.blob())
        try {
          blobs = await renderAll(await loadImage(objectUrl, false))
        } finally {
          URL.revokeObjectURL(objectUrl)
        }
      }

      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
      const files = blobs.map(
        (blob, i) => new File([blob], `carousel-${stamp}-${i + 1}.png`, { type: 'image/png' }),
      )

      const canShareFiles =
        typeof navigator.canShare === 'function' &&
        typeof navigator.share === 'function' &&
        window.matchMedia('(pointer: coarse)').matches &&
        navigator.canShare({ files })
      if (canShareFiles) {
        try {
          await navigator.share({ files })
          setNote('Slides sent to the share sheet. Pick Instagram, or save them to your gallery.')
          return
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return
        }
      }

      for (const file of files) {
        const url = URL.createObjectURL(file)
        const link = document.createElement('a')
        link.href = url
        link.download = file.name
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 2000)
        await sleep(400)
      }
      setNote(`Saved ${files.length} slides. Add them to Instagram in this order.`)
    } catch (err) {
      setError(err instanceof Error && err.message !== 'export' ? err.message : 'Could not export the slides. Try again.')
    } finally {
      setExporting(false)
    }
  }, [exporting, slides.length, renderAll, activeImage, photoUrl])

  const index = Math.min(current, Math.max(0, slides.length - 1))

  return (
    <div className="mt-4 space-y-4">
      <p className="max-w-prose text-sm text-[#8795A0]">
        Turns a longer text into swipeable slides: a hook, one point per slide and a closing line.
        The first and last slides use your photo, and the slides in between are plain dark panels.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={primaryClass}
          onClick={handleCreateClick}
          disabled={generating || ideaText.trim().length === 0}
        >
          {generating ? 'Splitting into slides...' : slides.length > 0 ? 'Make new slides' : 'Make carousel'}
        </button>
        {confirming && !generating ? (
          <span className="flex flex-wrap items-center gap-2 text-sm text-[#E9E4D8]">
            This replaces your slides.
            <button type="button" className={buttonClass} onClick={() => void generate()}>
              Replace
            </button>
            <button type="button" className={buttonClass} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </span>
        ) : null}
      </div>

      {error ? (
        <p className="text-sm text-[#F28B82]" role="alert">
          {error}
        </p>
      ) : null}
      {note ? <p className="text-sm text-[#A9B4BB]">{note}</p> : null}

      {slides.length > 0 ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={buttonClass}
              onClick={() => setCurrent(Math.max(0, index - 1))}
              disabled={index === 0}
            >
              Previous
            </button>
            <span className="text-sm text-[#A9B4BB]">
              Slide {index + 1} of {slides.length}
            </span>
            <button
              type="button"
              className={buttonClass}
              onClick={() => setCurrent(Math.min(slides.length - 1, index + 1))}
              disabled={index === slides.length - 1}
            >
              Next
            </button>
          </div>

          <canvas
            ref={canvasRef}
            className="w-full max-w-sm border border-[#2A3841]"
            style={{ aspectRatio: '1080 / 1350' }}
          />

          <div className="space-y-2">
            <label className="text-sm text-[#A9B4BB]" htmlFor="slide-text">
              Slide text. Wrap one phrase in *asterisks* to highlight it.
            </label>
            <textarea
              id="slide-text"
              className="min-h-[7rem] w-full resize-y border border-[#2A3841] bg-[#16222A] p-4 font-[Georgia,serif] text-lg leading-8 text-[#E9E4D8] focus:border-[#D4A24A] focus:outline-none"
              value={slides[index]}
              onChange={(event) => updateSlide(event.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={buttonClass} onClick={addSlide} disabled={slides.length >= MAX_SLIDES}>
              Add slide after this
            </button>
            <button type="button" className={buttonClass} onClick={removeSlide} disabled={slides.length <= 2}>
              Remove this slide
            </button>
          </div>

          <button type="button" className={primaryClass} onClick={() => void handleExport()} disabled={exporting}>
            {exporting ? 'Preparing slides...' : 'Save or share all slides'}
          </button>
        </div>
      ) : null}
    </div>
  )
}
