import {
  LIGHT_TEXT,
  MONO_SPACING,
  applyGrayscaleContrast,
  blockHeight,
  clamp,
  drawTracked,
  fitText,
  loadStyleFonts,
  monoFont,
  parseWords,
  serifFont,
  LINE_HEIGHT,
  type FittedText,
} from './renderStyles'

export const MOTION_WIDTH = 1080
export const MOTION_HEIGHT = 1920

export interface MotionSettings {
  text: string
  fontSize: number
  accentColor: string
  wordmark: string
  zoom: number
  offsetX: number
  offsetY: number
}

export interface MotionScene {
  settings: MotionSettings
  fitted: FittedText
  photo: HTMLCanvasElement | null
  duration: number
  lineStarts: number[]
}

const MARGIN = 96
const PHOTO_OVERSCAN = 1.15
const LEAD_IN = 0.3
const HOLD = 2.8

function easeInOut(value: number): number {
  return value < 0.5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2
}

function prerenderPhoto(image: HTMLImageElement, settings: MotionSettings): HTMLCanvasElement | null {
  if (image.naturalWidth <= 0 || image.naturalHeight <= 0) return null
  const w = Math.round(MOTION_WIDTH * PHOTO_OVERSCAN)
  const h = Math.round(MOTION_HEIGHT * PHOTO_OVERSCAN)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const zoom = clamp(settings.zoom, 1, 3)
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight) * zoom
  const drawW = image.naturalWidth * scale
  const drawH = image.naturalHeight * scale
  const dx = (w - drawW) / 2 + clamp(settings.offsetX, -1, 1) * (Math.max(0, drawW - w) / 2)
  const dy = (h - drawH) / 2 + clamp(settings.offsetY, -1, 1) * (Math.max(0, drawH - h) / 2)
  const supportsFilter = typeof ctx.filter === 'string'
  if (supportsFilter) ctx.filter = 'grayscale(1) contrast(1.15)'
  ctx.drawImage(image, dx, dy, drawW, drawH)
  ctx.filter = 'none'
  if (!supportsFilter) applyGrayscaleContrast(ctx, 0, 0, w, h, 1.15)
  return canvas
}

export async function buildMotionScene(
  settings: MotionSettings,
  image: HTMLImageElement | null,
): Promise<MotionScene> {
  await loadStyleFonts()
  const measure = document.createElement('canvas').getContext('2d')
  if (!measure) throw new Error('Canvas is not available.')
  const words = parseWords(settings.text.trim())
  const fitted = fitText(measure, words, MOTION_WIDTH - MARGIN * 2, MOTION_HEIGHT * 0.5, settings.fontSize)

  const visible = fitted.lines.filter((line) => !line.empty).length
  const step = visible > 8 ? 0.6 : 0.8
  const lineStarts: number[] = []
  let count = 0
  for (const line of fitted.lines) {
    lineStarts.push(line.empty ? -1 : LEAD_IN + count * step)
    if (!line.empty) count += 1
  }
  const duration = clamp(LEAD_IN + count * step + HOLD, 6, 16)

  return {
    settings,
    fitted,
    photo: image ? prerenderPhoto(image, settings) : null,
    duration,
    lineStarts,
  }
}

export function drawMotionFrame(
  ctx: CanvasRenderingContext2D,
  scene: MotionScene,
  seconds: number,
): void {
  const W = MOTION_WIDTH
  const H = MOTION_HEIGHT
  const t = clamp(seconds, 0, scene.duration)
  const progress = t / scene.duration

  ctx.fillStyle = '#0B1116'
  ctx.fillRect(0, 0, W, H)

  if (scene.photo) {
    const zoom = 1 + 0.1 * easeInOut(progress)
    const drawW = W * zoom
    const drawH = H * zoom
    const dx = (W - drawW) / 2 - progress * 14
    const dy = (H - drawH) / 2
    ctx.drawImage(scene.photo, 0, 0, scene.photo.width, scene.photo.height, dx, dy, drawW, drawH)
  }
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)'
  ctx.fillRect(0, 0, W, H)

  const { fitted, settings } = scene
  const total = blockHeight(fitted.lines, fitted.size)
  const topY = (H - total) / 2 + 90

  // Accent bar that draws itself in at the start
  const barProgress = clamp(t / 0.9, 0, 1)
  ctx.fillStyle = settings.accentColor
  ctx.fillRect(MARGIN, topY - 56, 72 * easeInOut(barProgress), 6)

  ctx.save()
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = serifFont(fitted.size, false)
  const space = ctx.measureText(' ').width
  let y = topY
  fitted.lines.forEach((line, index) => {
    if (line.empty) {
      y += fitted.size * LINE_HEIGHT * 0.55
      return
    }
    const alpha = clamp((t - scene.lineStarts[index]) / 0.55, 0, 1)
    if (alpha > 0) {
      const lift = (1 - easeInOut(alpha)) * 22
      let x = MARGIN
      ctx.globalAlpha = alpha
      for (const word of line.words) {
        ctx.font = serifFont(fitted.size, word.accent)
        ctx.fillStyle = word.accent ? settings.accentColor : LIGHT_TEXT
        ctx.fillText(word.text, x, y + lift)
        x += word.width + space
      }
    }
    y += fitted.size * LINE_HEIGHT
  })
  ctx.restore()

  const wordmark = settings.wordmark.trim()
  if (wordmark.length > 0) {
    ctx.save()
    ctx.font = monoFont()
    ctx.fillStyle = LIGHT_TEXT
    ctx.globalAlpha = 0.7 * clamp(t / 0.8, 0, 1)
    ctx.textBaseline = 'bottom'
    drawTracked(ctx, wordmark, MARGIN, H - 230, MONO_SPACING, 'left')
    ctx.restore()
  }
}

export interface RecordedVideo {
  blob: Blob
  extension: 'mp4' | 'webm'
}

function pickMimeType(): string {
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ]
  if (typeof MediaRecorder === 'undefined') return ''
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? ''
}

export function videoSupport(): 'mp4' | 'webm' | 'none' {
  const type = pickMimeType()
  if (!type) return 'none'
  return type.startsWith('video/mp4') ? 'mp4' : 'webm'
}

export async function recordMotion(
  scene: MotionScene,
  onProgress?: (fraction: number) => void,
): Promise<RecordedVideo> {
  const mimeType = pickMimeType()
  if (!mimeType) throw new Error('This browser cannot record video.')

  const canvas = document.createElement('canvas')
  canvas.width = MOTION_WIDTH
  canvas.height = MOTION_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available.')

  drawMotionFrame(ctx, scene, 0)
  const stream = canvas.captureStream(30)
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 })
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve()
  })

  recorder.start(250)
  const startedAt = performance.now()
  await new Promise<void>((resolve) => {
    const tick = () => {
      const seconds = (performance.now() - startedAt) / 1000
      drawMotionFrame(ctx, scene, seconds)
      onProgress?.(clamp(seconds / scene.duration, 0, 1))
      if (seconds >= scene.duration + 0.25) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  recorder.stop()
  await stopped
  stream.getTracks().forEach((track) => track.stop())

  const extension = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'
  return { blob: new Blob(chunks, { type: mimeType.split(';')[0] }), extension }
}
