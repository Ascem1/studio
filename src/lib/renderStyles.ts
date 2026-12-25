export type StyleKey = 'plate' | 'paper' | 'colour'
export type FormatKey = 'portrait' | 'wide'
export type StyleAlign = 'left' | 'center'

export interface StyleSettings {
  text: string
  align: StyleAlign
  fontSize: number
  accentColor: string
  wordmark: string
  zoom: number
  offsetX: number
  offsetY: number
}

export const FORMATS: Record<FormatKey, { width: number; height: number }> = {
  portrait: { width: 1080, height: 1350 },
  wide: { width: 1500, height: 1000 },
}

export const PAPER_COLOR = '#EFE9DC'
export const INK_COLOR = '#1B1A17'
export const LIGHT_TEXT = '#F7F3EA'
const DARK_BLOCK = '#14181B'
export const MONO_SIZE = 22
export const MONO_SPACING = 2.6
export const LINE_HEIGHT = 1.25
const EMPTY_LINE_RATIO = 0.55
const NEWLINE = '\n'

export interface Word {
  text: string
  accent: boolean
}
export interface LaidWord extends Word {
  width: number
}
export interface Line {
  words: LaidWord[]
  width: number
  empty: boolean
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function serifFont(size: number, accent: boolean): string {
  return accent
    ? `italic 500 ${size}px "Newsreader", Georgia, serif`
    : `400 ${size}px "Newsreader", Georgia, serif`
}

export function monoFont(): string {
  return `400 ${MONO_SIZE}px "IBM Plex Mono", monospace`
}

export async function loadStyleFonts(): Promise<void> {
  await Promise.all([
    document.fonts.load('400 64px "Newsreader"'),
    document.fonts.load('italic 500 64px "Newsreader"'),
    document.fonts.load(`400 ${MONO_SIZE}px "IBM Plex Mono"`),
  ])
}

// Text uses *asterisks* to mark a highlighted phrase.
export function parseWords(text: string): Word[] {
  const words: Word[] = []
  text.split('*').forEach((segment, segmentIndex) => {
    const accent = segmentIndex % 2 === 1
    segment.split(/(\n)/).forEach((piece) => {
      if (piece === NEWLINE) {
        words.push({ text: NEWLINE, accent: false })
        return
      }
      piece
        .split(/\s+/)
        .filter(Boolean)
        .forEach((word) => words.push({ text: word, accent }))
    })
  })
  return words
}

export function layoutLines(
  ctx: CanvasRenderingContext2D,
  words: Word[],
  maxWidth: number,
  size: number,
): Line[] {
  ctx.font = serifFont(size, false)
  const space = ctx.measureText(' ').width
  const lines: Line[] = []
  let current: LaidWord[] = []
  let width = 0

  const flush = () => {
    lines.push({ words: current, width, empty: false })
    current = []
    width = 0
  }

  for (const word of words) {
    if (word.text === NEWLINE) {
      if (current.length > 0) flush()
      else lines.push({ words: [], width: 0, empty: true })
      continue
    }
    ctx.font = serifFont(size, word.accent)
    const wordWidth = ctx.measureText(word.text).width
    const needed = current.length === 0 ? wordWidth : width + space + wordWidth
    if (needed > maxWidth && current.length > 0) {
      flush()
      current = [{ ...word, width: wordWidth }]
      width = wordWidth
    } else {
      current.push({ ...word, width: wordWidth })
      width = needed
    }
  }
  if (current.length > 0) flush()
  return lines
}

export function blockHeight(lines: Line[], size: number): number {
  return lines.reduce(
    (sum, line) => sum + size * LINE_HEIGHT * (line.empty ? EMPTY_LINE_RATIO : 1),
    0,
  )
}

export interface FittedText {
  lines: Line[]
  size: number
  height: number
}

// Largest size up to maxSize that fits the box. Short text gets bigger, long text smaller.
export function fitText(
  ctx: CanvasRenderingContext2D,
  words: Word[],
  maxWidth: number,
  maxHeight: number,
  maxSize: number,
): FittedText {
  const minSize = 28
  for (let size = Math.max(minSize, Math.round(maxSize)); size >= minSize; size -= 2) {
    const lines = layoutLines(ctx, words, maxWidth, size)
    const height = blockHeight(lines, size)
    if (height <= maxHeight) return { lines, size, height }
  }
  const lines = layoutLines(ctx, words, maxWidth, minSize)
  return { lines, size: minSize, height: blockHeight(lines, minSize) }
}

export function drawLines(
  ctx: CanvasRenderingContext2D,
  lines: Line[],
  size: number,
  originX: number,
  topY: number,
  boxWidth: number,
  align: StyleAlign,
  textColor: string,
  accentColor: string,
): void {
  ctx.save()
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = serifFont(size, false)
  const space = ctx.measureText(' ').width
  let y = topY
  for (const line of lines) {
    if (line.empty) {
      y += size * LINE_HEIGHT * EMPTY_LINE_RATIO
      continue
    }
    let x = align === 'center' ? originX + (boxWidth - line.width) / 2 : originX
    for (const word of line.words) {
      ctx.font = serifFont(size, word.accent)
      ctx.fillStyle = word.accent ? accentColor : textColor
      ctx.fillText(word.text, x, y)
      x += word.width + space
    }
    y += size * LINE_HEIGHT
  }
  ctx.restore()
}

export function drawTracked(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  spacing: number,
  align: 'left' | 'right',
): void {
  const chars = Array.from(text)
  const widths = chars.map((char) => ctx.measureText(char).width)
  const total = widths.reduce((sum, w) => sum + w, 0) + spacing * Math.max(0, chars.length - 1)
  let cursor = align === 'right' ? x - total : x
  ctx.textAlign = 'left'
  chars.forEach((char, index) => {
    ctx.fillText(char, cursor, y)
    cursor += widths[index] + spacing
  })
}

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

let grainTile: HTMLCanvasElement | null = null
function getGrainTile(): HTMLCanvasElement {
  if (grainTile) return grainTile
  const tile = document.createElement('canvas')
  tile.width = 220
  tile.height = 220
  const tctx = tile.getContext('2d')
  if (tctx) {
    const data = tctx.createImageData(220, 220)
    const rand = mulberry32(20261224)
    for (let i = 0; i < data.data.length; i += 4) {
      const shade = rand() > 0.5 ? 255 : 0
      data.data[i] = shade
      data.data[i + 1] = shade
      data.data[i + 2] = shade
      data.data[i + 3] = Math.floor(rand() * 255)
    }
    tctx.putImageData(data, 0, 0)
  }
  grainTile = tile
  return tile
}

export function drawGrain(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  alpha: number,
): void {
  const pattern = ctx.createPattern(getGrainTile(), 'repeat')
  if (!pattern) return
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = pattern
  ctx.fillRect(x, y, w, h)
  ctx.restore()
}

export function isLightColor(hex: string): boolean {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!match) return false
  const n = parseInt(match[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62
}

export function applyGrayscaleContrast(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  contrast: number,
): void {
  try {
    const data = ctx.getImageData(x, y, w, h)
    const px = data.data
    for (let i = 0; i < px.length; i += 4) {
      const gray = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
      const value = clamp((gray - 128) * contrast + 128, 0, 255)
      px[i] = value
      px[i + 1] = value
      px[i + 2] = value
    }
    ctx.putImageData(data, x, y)
  } catch {
    // A tainted canvas cannot be read, keep the photo in colour rather than failing.
  }
}

// Draws a black and white, cover-fitted photo inside a rectangle.
export function drawPhotoCover(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  zoomValue: number,
  offsetXValue: number,
  offsetYValue: number,
): void {
  if (image.naturalWidth <= 0 || image.naturalHeight <= 0) return
  const zoom = clamp(zoomValue, 1, 3)
  const offsetX = clamp(offsetXValue, -1, 1)
  const offsetY = clamp(offsetYValue, -1, 1)
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight) * zoom
  const drawW = image.naturalWidth * scale
  const drawH = image.naturalHeight * scale
  const dx = x + (w - drawW) / 2 + offsetX * (Math.max(0, drawW - w) / 2)
  const dy = y + (h - drawH) / 2 + offsetY * (Math.max(0, drawH - h) / 2)
  const supportsFilter = typeof ctx.filter === 'string'

  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  if (supportsFilter) ctx.filter = 'grayscale(1) contrast(1.15)'
  ctx.drawImage(image, dx, dy, drawW, drawH)
  ctx.restore()
  if (!supportsFilter) applyGrayscaleContrast(ctx, x, y, w, h, 1.15)
}

export async function drawStyled(
  canvas: HTMLCanvasElement,
  style: StyleKey,
  format: FormatKey,
  settings: StyleSettings,
  image: HTMLImageElement | null,
): Promise<void> {
  const { width: W, height: H } = FORMATS[format]
  await loadStyleFonts()
  if (canvas.width !== W) canvas.width = W
  if (canvas.height !== H) canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const margin = format === 'portrait' ? 96 : 110
  const accent = settings.accentColor || '#C9442B'
  const words = parseWords(settings.text.trim())
  const wordmark = settings.wordmark.trim()
  ctx.clearRect(0, 0, W, H)

  // Panel geometry: where the text lives, and which colours it uses.
  let panelX = 0
  let panelY = 0
  let panelW = W
  let panelH = H
  let background = PAPER_COLOR
  let textColor = INK_COLOR
  let accentText = accent
  let ruleColor = 'rgba(27, 26, 23, 0.25)'
  let moodGrain = 0.07

  if (style === 'plate') {
    if (format === 'portrait') {
      const photoH = Math.round(H * 0.56)
      panelY = photoH
      panelH = H - photoH
    } else {
      const photoW = Math.round(W * 0.5)
      panelX = photoW
      panelW = W - photoW
    }
  } else if (style === 'colour') {
    background = accent
    const light = isLightColor(accent)
    textColor = light ? INK_COLOR : LIGHT_TEXT
    accentText = textColor
    ruleColor = light ? 'rgba(27, 26, 23, 0.3)' : 'rgba(247, 243, 234, 0.35)'
    moodGrain = 0.06
  }

  // Background
  ctx.fillStyle = background
  ctx.fillRect(0, 0, W, H)

  if (style === 'plate') {
    const photoRect =
      format === 'portrait'
        ? { x: 0, y: 0, w: W, h: panelY }
        : { x: 0, y: 0, w: panelX, h: H }
    ctx.fillStyle = DARK_BLOCK
    ctx.fillRect(photoRect.x, photoRect.y, photoRect.w, photoRect.h)
    if (image) {
      drawPhotoCover(
        ctx,
        image,
        photoRect.x,
        photoRect.y,
        photoRect.w,
        photoRect.h,
        settings.zoom,
        settings.offsetX,
        settings.offsetY,
      )
    }
    // Thin accent rule between photo and paper
    ctx.fillStyle = accent
    if (format === 'portrait') ctx.fillRect(0, panelY - 3, W, 6)
    else ctx.fillRect(panelX - 3, 0, 6, H)
  }

  drawGrain(ctx, panelX, panelY, panelW, panelH, moodGrain)

  // Text block
  const innerX = panelX + (style === 'plate' && format === 'wide' ? Math.round(margin * 0.75) : margin)
  const innerW = panelW - (innerX - panelX) - (style === 'plate' && format === 'wide' ? Math.round(margin * 0.75) : margin)
  const footerH = 74
  const topPad = style === 'plate' ? (format === 'portrait' ? 70 : margin) : margin + 52
  const boxTop = panelY + topPad
  const boxBottom = panelY + panelH - margin - footerH
  const boxH = Math.max(120, boxBottom - boxTop)

  const fitted = fitText(ctx, words, innerW, boxH, settings.fontSize)
  const textTop = style === 'plate' ? boxTop : boxTop + Math.max(0, (boxH - fitted.height) / 2)
  drawLines(ctx, fitted.lines, fitted.size, innerX, textTop, innerW, settings.align, textColor, accentText)

  // Small accent bar, top left of the text area (paper and colour styles)
  if (style !== 'plate') {
    ctx.fillStyle = style === 'colour' ? textColor : accent
    ctx.fillRect(innerX, margin, 56, 6)
  }

  // Footer rule and wordmark
  ctx.save()
  ctx.strokeStyle = ruleColor
  ctx.lineWidth = 1.5
  ctx.beginPath()
  const ruleY = panelY + panelH - margin - 34
  ctx.moveTo(innerX, ruleY)
  ctx.lineTo(innerX + innerW, ruleY)
  ctx.stroke()
  if (wordmark.length > 0) {
    ctx.font = monoFont()
    ctx.fillStyle = textColor
    ctx.globalAlpha = 0.72
    ctx.textBaseline = 'bottom'
    drawTracked(ctx, wordmark, innerX, panelY + panelH - margin, MONO_SPACING, 'left')
  }
  ctx.restore()
}
