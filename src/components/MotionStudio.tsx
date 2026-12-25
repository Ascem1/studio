import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  MOTION_HEIGHT,
  MOTION_WIDTH,
  buildMotionScene,
  drawMotionFrame,
  recordMotion,
  videoSupport,
  type MotionScene,
  type MotionSettings,
} from '../lib/renderMotion'
import {
  deliverFiles,
  loadImage,
  loadProxyImage,
  readPref,
  timestamp,
  writePref,
} from '../lib/photoUtils'
import type { PhotoResult } from './PhotoPicker'

interface MotionStudioProps {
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

function motionPhotoUrl(photo: PhotoResult): string {
  const base = photo.rawUrl || photo.regularUrl
  if (!base) return ''
  try {
    const parsed = new URL(base)
    parsed.searchParams.set('w', '1800')
    parsed.searchParams.set('h', '3200')
    parsed.searchParams.set('fit', 'crop')
    return parsed.toString()
  } catch {
    return base
  }
}

export function MotionStudio({ ideaText, pushedText, selectedPhoto, onChangePhoto }: MotionStudioProps) {
  const [text, setText] = useState(ideaText)
  const [seenPushId, setSeenPushId] = useState<number | null>(pushedText?.id ?? null)
  if (pushedText && pushedText.id !== seenPushId) {
    setSeenPushId(pushedText.id)
    setText(pushedText.text)
  }

  const [fontSize, setFontSize] = useState(72)
  const [accent, setAccent] = useState(() => readPref(ACCENT_KEY, DEFAULT_ACCENT))
  const [wordmark, setWordmark] = useState(() => readPref(WORDMARK_KEY, ''))
  const [photoImage, setPhotoImage] = useState<HTMLImageElement | null>(null)
  const [scene, setScene] = useState<MotionScene | null>(null)
  const [recording, setRecording] = useState(false)
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<{ file: File; url: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const support = useMemo(() => videoSupport(), [])
  const photoUrl = selectedPhoto ? motionPhotoUrl(selectedPhoto) : ''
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

  const settings = useMemo<MotionSettings>(
    () => ({ text, fontSize, accentColor: accent, wordmark, zoom: 1, offsetX: 0, offsetY: 0 }),
    [text, fontSize, accent, wordmark],
  )

  useEffect(() => {
    let cancelled = false
    buildMotionScene(settings, activeImage)
      .then((built) => {
        if (!cancelled) setScene(built)
      })
      .catch(() => {
        if (!cancelled) setScene(null)
      })
    return () => {
      cancelled = true
    }
  }, [settings, activeImage])

  // Live looping preview
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !scene) return
    canvas.width = MOTION_WIDTH
    canvas.height = MOTION_HEIGHT
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let frame = 0
    const startedAt = performance.now()
    const loop = scene.duration + 0.8
    const tick = () => {
      drawMotionFrame(ctx, scene, ((performance.now() - startedAt) / 1000) % loop)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [scene])

  useEffect(() => {
    return () => {
      if (result) URL.revokeObjectURL(result.url)
    }
  }, [result])

  const handleRecord = useCallback(async () => {
    if (recording || !scene) return
    setRecording(true)
    setProgress(0)
    setError(null)
    setNote(null)
    setResult(null)
    try {
      let recorded
      try {
        recorded = await recordMotion(scene, setProgress)
      } catch (err) {
        if (!photoUrl) throw err
        const proxied = await loadProxyImage(photoUrl)
        const retryScene = await buildMotionScene(settings, proxied)
        recorded = await recordMotion(retryScene, setProgress)
      }
      const file = new File([recorded.blob], `motion-${timestamp()}.${recorded.extension}`, {
        type: recorded.blob.type,
      })
      setResult({ file, url: URL.createObjectURL(recorded.blob) })
      if (recorded.extension === 'webm') {
        setNote(
          'This browser saved a WebM video, which Instagram may not accept. Chrome on Android or Safari on iPhone make MP4.',
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not make the video.')
    } finally {
      setRecording(false)
    }
  }, [recording, scene, photoUrl, settings])

  const handleDeliver = useCallback(async () => {
    if (!result) return
    const outcome = await deliverFiles([result.file])
    if (outcome === 'shared') setNote('Sent to the share sheet. Choose Instagram, then pick Reel.')
    if (outcome === 'downloaded') setNote('Saved to your downloads. Upload it as a Reel and add music there.')
  }, [result])

  if (support === 'none') {
    return (
      <p className="text-sm text-[#F28B82]">
        This browser cannot record video. Try Chrome on Android or Safari on iPhone.
      </p>
    )
  }

  return (
    <div className="space-y-5">
      <p className="max-w-prose text-sm text-[#8795A0]">
        A short vertical video, 9:16: your photo drifts slowly while the text appears line by line.
        Reels are the format Instagram uses to show posts to people who don't follow you yet. Add
        music from the Music section when you upload it.
      </p>

      {!selectedPhoto ? (
        <div className="space-y-2 border border-[#2A3841] p-4">
          <p className="text-sm text-[#A9B4BB]">
            Works best with a photo. Without one you get a plain dark background.
          </p>
          <button type="button" className={buttonClass} onClick={onChangePhoto}>
            Choose a photo
          </button>
        </div>
      ) : null}

      <canvas
        ref={canvasRef}
        className="w-full max-w-[260px] border border-[#2A3841]"
        style={{ aspectRatio: '1080 / 1920' }}
      />

      <div className="space-y-2">
        <label className={labelClass} htmlFor="motion-text">
          Video text. Wrap a phrase in *asterisks* to highlight it.
        </label>
        <textarea
          id="motion-text"
          className="min-h-[8rem] w-full resize-y border border-[#2A3841] bg-[#16222A] p-4 font-[Georgia,serif] text-lg leading-8 text-[#E9E4D8] focus:border-[#D4A24A] focus:outline-none"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <p className="text-xs text-[#8795A0]">
          Video length: {scene ? `${scene.duration.toFixed(1)} seconds` : '...'}. Shorter text
          makes a shorter, punchier video.
        </p>
      </div>

      <label className={labelClass}>
        Largest text size: {fontSize}
        <input type="range" min={48} max={120} step={2} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} className={sliderClass} />
      </label>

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

      <div className="space-y-3">
        <button type="button" className={primaryClass} onClick={() => void handleRecord()} disabled={recording || !scene}>
          {recording ? `Recording ${Math.round(progress * 100)}%` : result ? 'Make it again' : 'Make video'}
        </button>
        {recording ? (
          <p className="text-sm text-[#D4A24A]">
            Recording happens live. Keep this screen open and awake until it finishes.
          </p>
        ) : null}
      </div>

      {error ? (
        <p className="text-sm text-[#F28B82]" role="alert">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="space-y-3">
          <video src={result.url} controls playsInline loop className="w-full max-w-[260px] border border-[#2A3841]" />
          <button type="button" className={primaryClass} onClick={() => void handleDeliver()}>
            Save or share video
          </button>
        </div>
      ) : null}
      {note ? <p className="text-sm text-[#A9B4BB]">{note}</p> : null}
    </div>
  )
}
