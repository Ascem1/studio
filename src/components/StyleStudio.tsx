import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  drawStyled,
  type FormatKey,
  type StyleAlign,
  type StyleKey,
  type StyleSettings,
} from '../lib/renderStyles'
import {
  canvasToPng,
  deliverFiles,
  loadImage,
  loadProxyImage,
  photoWideUrl,
  readPref,
  timestamp,
  writePref,
} from '../lib/photoUtils'
import type { PhotoResult } from './PhotoPicker'

interface StyleStudioProps {
  styleKey: StyleKey
  ideaText: string
  pushedText?: { id: number; text: string } | null
  selectedPhoto: PhotoResult | null
  onChangePhoto: () => void
}

const ACCENT_KEY = 'studio.accent'
const WORDMARK_KEY = 'studio.wordmark'
const DEFAULT_ACCENT = '#C9442B'

const buttonClass =
  'cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-sm text-[#E9E4D8] hover:border-[#2F7A8F] disabled:cursor-not-allowed disabled:opacity-50'
const primaryClass =
  'cursor-pointer border border-[#2F7A8F] bg-[#2F7A8F] px-5 py-2 text-sm text-white hover:bg-[#3C8DA3] disabled:cursor-not-allowed disabled:opacity-50'
const labelClass = 'block text-sm text-[#A9B4BB]'
const sliderClass = 'w-full accent-[#2F7A8F]'

function toggleClass(active: boolean): string {
  return `cursor-pointer border px-3 py-2 text-sm ${
    active ? 'border-[#D4A24A] text-[#E9E4D8]' : 'border-[#2A3841] text-[#8795A0]'
  }`
}

export function StyleStudio({
  styleKey,
  ideaText,
  pushedText,
  selectedPhoto,
  onChangePhoto,
}: StyleStudioProps) {
  const [text, setText] = useState(ideaText)
  const [seenPushId, setSeenPushId] = useState<number | null>(pushedText?.id ?? null)
  if (pushedText && pushedText.id !== seenPushId) {
    setSeenPushId(pushedText.id)
    setText(pushedText.text)
  }

  const [align, setAlign] = useState<StyleAlign>('left')
  const [format, setFormat] = useState<FormatKey>('portrait')
  const [fontSize, setFontSize] = useState(84)
  const [zoom, setZoom] = useState(1)
  const [offsetX, setOffsetX] = useState(0)
  const [offsetY, setOffsetY] = useState(0)
  const [accent, setAccent] = useState(() => readPref(ACCENT_KEY, DEFAULT_ACCENT))
  const [wordmark, setWordmark] = useState(() => readPref(WORDMARK_KEY, ''))
  const [photoImage, setPhotoImage] = useState<HTMLImageElement | null>(null)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const photoUrl = selectedPhoto ? photoWideUrl(selectedPhoto) : ''
  const activeImage = photoUrl ? photoImage : null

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

  const settings = useMemo<StyleSettings>(
    () => ({ text, align, fontSize, accentColor: accent, wordmark, zoom, offsetX, offsetY }),
    [text, align, fontSize, accent, wordmark, zoom, offsetX, offsetY],
  )

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    void drawStyled(canvas, styleKey, format, settings, activeImage)
  }, [styleKey, format, settings, activeImage])

  const handleExport = useCallback(async () => {
    if (exporting) return
    setExporting(true)
    setError(null)
    setNote(null)
    try {
      const canvas = document.createElement('canvas')
      let blob: Blob
      try {
        await drawStyled(canvas, styleKey, format, settings, activeImage)
        blob = await canvasToPng(canvas)
      } catch {
        if (!photoUrl) throw new Error('Could not export the image. Try again.')
        const proxied = await loadProxyImage(photoUrl)
        await drawStyled(canvas, styleKey, format, settings, proxied)
        blob = await canvasToPng(canvas)
      }
      const file = new File([blob], `${styleKey}-${format}-${timestamp()}.png`, {
        type: 'image/png',
      })
      const result = await deliverFiles([file])
      if (result === 'shared') setNote('Sent to the share sheet. Choose Save Image or Instagram.')
      if (result === 'downloaded') setNote('Saved to your downloads.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export the image.')
    } finally {
      setExporting(false)
    }
  }, [exporting, styleKey, format, settings, activeImage, photoUrl])

  const needsPhoto = styleKey === 'plate' && !selectedPhoto

  return (
    <div className="space-y-5">
      {needsPhoto ? (
        <div className="space-y-2 border border-[#2A3841] p-4">
          <p className="text-sm text-[#A9B4BB]">This style needs a photo. Choose one in the picker above.</p>
          <button type="button" className={buttonClass} onClick={onChangePhoto}>
            Choose a photo
          </button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={toggleClass(format === 'portrait')} onClick={() => setFormat('portrait')}>
          Instagram 4:5
        </button>
        <button type="button" className={toggleClass(format === 'wide')} onClick={() => setFormat('wide')}>
          Wide, for Substack
        </button>
      </div>

      <canvas
        ref={canvasRef}
        className="w-full max-w-md border border-[#2A3841]"
        style={{ aspectRatio: format === 'portrait' ? '1080 / 1350' : '1500 / 1000' }}
      />

      <div className="space-y-2">
        <label className={labelClass} htmlFor={`style-text-${styleKey}`}>
          Post text. Wrap a phrase in *asterisks* to highlight it.
        </label>
        <textarea
          id={`style-text-${styleKey}`}
          className="min-h-[8rem] w-full resize-y border border-[#2A3841] bg-[#16222A] p-4 font-[Georgia,serif] text-lg leading-8 text-[#E9E4D8] focus:border-[#D4A24A] focus:outline-none"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <p className="text-xs text-[#8795A0]">
          {text.trim().split(/\s+/).filter(Boolean).length} words. The text shrinks to fit, so long
          texts work better as a carousel.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={toggleClass(align === 'left')} onClick={() => setAlign('left')}>
          Left
        </button>
        <button type="button" className={toggleClass(align === 'center')} onClick={() => setAlign('center')}>
          Centre
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className={labelClass}>
          Largest text size: {fontSize}
          <input type="range" min={48} max={150} step={2} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} className={sliderClass} />
        </label>
        {styleKey === 'plate' ? (
          <>
            <label className={labelClass}>
              Photo zoom: {zoom.toFixed(2)}
              <input type="range" min={1} max={3} step={0.05} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className={sliderClass} />
            </label>
            <label className={labelClass}>
              Photo left or right
              <input type="range" min={-1} max={1} step={0.05} value={offsetX} onChange={(e) => setOffsetX(Number(e.target.value))} className={sliderClass} />
            </label>
            <label className={labelClass}>
              Photo up or down
              <input type="range" min={-1} max={1} step={0.05} value={offsetY} onChange={(e) => setOffsetY(Number(e.target.value))} className={sliderClass} />
            </label>
          </>
        ) : null}
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <label className={labelClass}>
          Accent colour
          <input
            type="color"
            value={accent}
            onChange={(e) => {
              setAccent(e.target.value)
              writePref(ACCENT_KEY, e.target.value)
            }}
            className="mt-1 block h-11 w-20 cursor-pointer"
          />
        </label>
        <label className={`${labelClass} flex-1`}>
          Wordmark
          <input
            type="text"
            value={wordmark}
            placeholder="Optional"
            onChange={(e) => {
              setWordmark(e.target.value)
              writePref(WORDMARK_KEY, e.target.value)
            }}
            className="mt-1 block w-full border border-[#2A3841] px-3 py-2 text-base text-[#E9E4D8]"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primaryClass} onClick={() => void handleExport()} disabled={exporting || needsPhoto}>
          {exporting ? 'Preparing...' : 'Save or share PNG'}
        </button>
        {selectedPhoto && styleKey === 'plate' ? (
          <button type="button" className={buttonClass} onClick={onChangePhoto}>
            Change photo
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="text-sm text-[#F28B82]" role="alert">
          {error}
        </p>
      ) : null}
      {note ? <p className="text-sm text-[#A9B4BB]">{note}</p> : null}
    </div>
  )
}
