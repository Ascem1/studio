export type TextAlign = 'left' | 'center'
export type VerticalPosition = 'top' | 'middle' | 'bottom'

export interface PostSettings {
  text: string
  align: TextAlign
  verticalPosition: VerticalPosition
  fontSize: number
  overlayOpacity: number
  zoom: number
  offsetX: number
  offsetY: number
  accentColor: string
  observationNumber: string
  wordmark: string
}

const CANVAS_WIDTH = 1080
const CANVAS_HEIGHT = 1350
const MARGIN = 96
const MAX_TEXT_WIDTH = CANVAS_WIDTH - MARGIN * 2
const LINE_HEIGHT_RATIO = 1.25
const MONO_SIZE = 22
const MONO_LETTER_SPACING = 2.6
const LABEL_SAFE_GAP = 48

const TEXT_COLOR = '#F4F1EA'
const MONO_COLOR = 'rgba(244, 241, 234, 0.8)'
const DEFAULT_ACCENT = '#C9442B'

interface TextSegment {
  text: string
  accent: boolean
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

export function formatObservationNumber(raw: string): string {
  const cleaned = raw.trim()
  if (!cleaned) return '001'
  if (/^\d+$/.test(cleaned)) {
    return cleaned.padStart(3, '0')
  }
  return cleaned
}

function parseAccentParagraphs(text: string): TextSegment[][] {
  const firstStar = text.indexOf('*')
  const secondStar = firstStar >= 0 ? text.indexOf('*', firstStar + 1) : -1

  let segments: TextSegment[]
  if (firstStar >= 0 && secondStar > firstStar + 1) {
    segments = [
      { text: text.slice(0, firstStar), accent: false },
      { text: text.slice(firstStar + 1, secondStar), accent: true },
      { text: text.slice(secondStar + 1).replace(/\*/g, ''), accent: false },
    ]
  } else {
    segments = [{ text: text.replace(/\*/g, ''), accent: false }]
  }

  // Split into paragraphs on newlines while preserving accent flags per character run.
  const paragraphs: TextSegment[][] = [[]]
  for (const seg of segments) {
    if (!seg.text) continue
    const parts = seg.text.replace(/\r\n/g, '\n').split('\n')
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        paragraphs.push([])
      }
      if (parts[i]) {
        paragraphs[paragraphs.length - 1].push({
          text: parts[i],
          accent: seg.accent,
        })
      }
    }
  }

  return paragraphs
}

function tokenizeParagraph(paragraph: TextSegment[]): TextSegment[][] {
  // Group contiguous non-whitespace characters into word tokens so punctuation
  // attached to an accented span stays glued to the word during wrapping.
  const tokens: TextSegment[][] = []
  let currentWord: TextSegment[] = []

  const flushWord = () => {
    if (currentWord.length > 0) {
      tokens.push(currentWord)
      currentWord = []
    }
  }

  for (const seg of paragraph) {
    const pieces = seg.text.split(/(\s+)/)
    for (const piece of pieces) {
      if (!piece) continue
      if (/^\s+$/.test(piece)) {
        flushWord()
        tokens.push([{ text: ' ', accent: seg.accent }])
      } else {
        currentWord.push({ text: piece, accent: seg.accent })
      }
    }
  }
  flushWord()

  return tokens
}

function measureSegments(
  ctx: CanvasRenderingContext2D,
  segments: TextSegment[],
): number {
  let width = 0
  for (const seg of segments) {
    width += ctx.measureText(seg.text).width
  }
  return width
}

function breakLongToken(
  ctx: CanvasRenderingContext2D,
  token: TextSegment[],
  maxWidth: number,
): TextSegment[][] {
  const lines: TextSegment[][] = []
  let currentLine: TextSegment[] = []
  let currentWidth = 0

  for (const seg of token) {
    for (const char of seg.text) {
      const charWidth = ctx.measureText(char).width
      if (currentLine.length > 0 && currentWidth + charWidth > maxWidth) {
        lines.push(currentLine)
        currentLine = []
        currentWidth = 0
      }
      const last = currentLine[currentLine.length - 1]
      if (last && last.accent === seg.accent) {
        last.text += char
      } else {
        currentLine.push({ text: char, accent: seg.accent })
      }
      currentWidth += charWidth
    }
  }

  if (currentLine.length > 0) {
    lines.push(currentLine)
  }
  return lines
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): TextSegment[][] {
  const paragraphs = parseAccentParagraphs(text)
  const lines: TextSegment[][] = []

  for (const paragraph of paragraphs) {
    const tokens = tokenizeParagraph(paragraph)
    if (tokens.length === 0) {
      lines.push([])
      continue
    }

    let currentLine: TextSegment[] = []
    let currentWidth = 0
    let pendingSpace: TextSegment | null = null

    for (const token of tokens) {
      const isSpace = token.length === 1 && token[0].text === ' '
      if (isSpace) {
        if (currentLine.length > 0) {
          pendingSpace = token[0]
        }
        continue
      }

      const tokenWidth = measureSegments(ctx, token)
      const spaceWidth = pendingSpace ? ctx.measureText(pendingSpace.text).width : 0

      if (currentLine.length === 0) {
        if (tokenWidth <= maxWidth) {
          currentLine.push(...token)
          currentWidth = tokenWidth
        } else {
          const broken = breakLongToken(ctx, token, maxWidth)
          for (let i = 0; i < broken.length - 1; i++) {
            lines.push(broken[i])
          }
          currentLine = broken[broken.length - 1] ?? []
          currentWidth = measureSegments(ctx, currentLine)
        }
        pendingSpace = null
        continue
      }

      if (currentWidth + spaceWidth + tokenWidth <= maxWidth) {
        if (pendingSpace) {
          currentLine.push(pendingSpace)
          currentWidth += spaceWidth
        }
        currentLine.push(...token)
        currentWidth += tokenWidth
        pendingSpace = null
      } else {
        lines.push(currentLine)
        currentLine = []
        currentWidth = 0
        pendingSpace = null

        if (tokenWidth <= maxWidth) {
          currentLine.push(...token)
          currentWidth = tokenWidth
        } else {
          const broken = breakLongToken(ctx, token, maxWidth)
          for (let i = 0; i < broken.length - 1; i++) {
            lines.push(broken[i])
          }
          currentLine = broken[broken.length - 1] ?? []
          currentWidth = measureSegments(ctx, currentLine)
        }
      }
    }

    if (currentLine.length > 0) {
      lines.push(currentLine)
    }
  }

  // Trim trailing empty lines so vertical alignment reflects visible text.
  while (lines.length > 0 && lines[lines.length - 1].length === 0) {
    lines.pop()
  }

  return lines
}

function applyManualGrayscaleContrast(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  contrast: number,
): void {
  try {
    const imageData = ctx.getImageData(0, 0, width, height)
    const data = imageData.data
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
      const adjusted = clamp((luma - 128) * contrast + 128, 0, 255)
      data[i] = adjusted
      data[i + 1] = adjusted
      data[i + 2] = adjusted
    }
    ctx.putImageData(imageData, 0, 0)
  } catch {
    // Ignore if canvas is tainted; export flow will retry via /api/photos/image.
  }
}

function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  letterSpacing: number,
  align: 'left' | 'right',
): void {
  const chars = Array.from(text)
  if (chars.length === 0) return

  let totalWidth = 0
  for (let i = 0; i < chars.length; i++) {
    totalWidth += ctx.measureText(chars[i]).width
    if (i < chars.length - 1) totalWidth += letterSpacing
  }

  let cursorX = align === 'right' ? x - totalWidth : x
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cursorX, y)
    cursorX += ctx.measureText(chars[i]).width + letterSpacing
  }
}

async function ensureFontsLoaded(fontSize: number): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return
  const clampedSize = Math.round(clamp(fontSize, 40, 110))
  await Promise.allSettled([
    document.fonts.load(`400 ${clampedSize}px "Newsreader"`),
    document.fonts.load(`500 ${clampedSize}px "Newsreader"`),
    document.fonts.load(`italic 400 ${clampedSize}px "Newsreader"`),
    document.fonts.load(`400 ${MONO_SIZE}px "IBM Plex Mono"`),
  ])
  await document.fonts.ready.catch(() => {})
}

export async function drawPost(
  canvas: HTMLCanvasElement,
  settings: PostSettings,
  image: HTMLImageElement | null,
): Promise<void> {
  if (canvas.width !== CANVAS_WIDTH) canvas.width = CANVAS_WIDTH
  if (canvas.height !== CANVAS_HEIGHT) canvas.height = CANVAS_HEIGHT

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const fontSize = clamp(settings.fontSize, 40, 110)
  await ensureFontsLoaded(fontSize)

  ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)
  ctx.fillStyle = '#141210'
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)

  // a. Photo: cover-fit + zoom + pan + grayscale & contrast
  if (image && image.naturalWidth > 0 && image.naturalHeight > 0) {
    const zoom = clamp(settings.zoom, 1, 3)
    const offsetX = clamp(settings.offsetX, -1, 1)
    const offsetY = clamp(settings.offsetY, -1, 1)

    const baseScale = Math.max(
      CANVAS_WIDTH / image.naturalWidth,
      CANVAS_HEIGHT / image.naturalHeight,
    )
    const scale = baseScale * zoom
    const drawW = image.naturalWidth * scale
    const drawH = image.naturalHeight * scale

    const overflowX = Math.max(0, drawW - CANVAS_WIDTH)
    const overflowY = Math.max(0, drawH - CANVAS_HEIGHT)

    const dx = (CANVAS_WIDTH - drawW) / 2 + offsetX * (overflowX / 2)
    const dy = (CANVAS_HEIGHT - drawH) / 2 + offsetY * (overflowY / 2)

    const supportsFilter = typeof ctx.filter === 'string'
    ctx.save()
    if (supportsFilter) {
      ctx.filter = 'grayscale(1) contrast(1.15)'
    }
    ctx.drawImage(image, dx, dy, drawW, drawH)
    ctx.restore()

    if (!supportsFilter) {
      applyManualGrayscaleContrast(ctx, CANVAS_WIDTH, CANVAS_HEIGHT, 1.15)
    }
  }

  // b. Flat dark overlay (no gradient)
  const overlayOpacity = clamp(settings.overlayOpacity, 0, 0.8)
  if (overlayOpacity > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${overlayOpacity})`
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)
  }

  // c & d. Main text in Newsreader with optional single *accent* span
  const trimmedText = settings.text.trim()
  if (trimmedText.length > 0) {
    ctx.save()
    ctx.font = `400 ${fontSize}px "Newsreader", Georgia, serif`
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'

    const lines = wrapText(ctx, trimmedText, MAX_TEXT_WIDTH)
    if (lines.length > 0) {
      const lineHeight = fontSize * LINE_HEIGHT_RATIO
      const blockHeight = (lines.length - 1) * lineHeight + fontSize

      const safeTop = MARGIN + MONO_SIZE + LABEL_SAFE_GAP
      const safeBottom = CANVAS_HEIGHT - MARGIN - MONO_SIZE - LABEL_SAFE_GAP

      let blockTop: number
      if (settings.verticalPosition === 'top') {
        blockTop = safeTop
      } else if (settings.verticalPosition === 'middle') {
        blockTop = Math.max(safeTop, (safeTop + safeBottom - blockHeight) / 2)
      } else {
        blockTop = Math.max(safeTop, safeBottom - blockHeight)
      }

      const accentColor = settings.accentColor || DEFAULT_ACCENT

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (line.length === 0) continue

        const lineWidth = measureSegments(ctx, line)
        let cursorX =
          settings.align === 'center'
            ? (CANVAS_WIDTH - lineWidth) / 2
            : MARGIN
        const lineY = blockTop + i * lineHeight

        for (const seg of line) {
          ctx.fillStyle = seg.accent ? accentColor : TEXT_COLOR
          ctx.fillText(seg.text, cursorX, lineY)
          cursorX += ctx.measureText(seg.text).width
        }
      }
    }
    ctx.restore()
  }

  // e. Top-left label: "OBSERVATION NO. XXX"
  ctx.save()
  ctx.font = `400 ${MONO_SIZE}px "IBM Plex Mono", monospace`
  ctx.fillStyle = MONO_COLOR
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  const obsLabel = `OBSERVATION NO. ${formatObservationNumber(settings.observationNumber)}`
  drawTrackedText(ctx, obsLabel, MARGIN, MARGIN, MONO_LETTER_SPACING, 'left')

  // f. Bottom-right wordmark (if non-empty)
  const wordmark = settings.wordmark.trim()
  if (wordmark.length > 0) {
    ctx.textBaseline = 'bottom'
    drawTrackedText(
      ctx,
      wordmark,
      CANVAS_WIDTH - MARGIN,
      CANVAS_HEIGHT - MARGIN,
      MONO_LETTER_SPACING,
      'right',
    )
  }
  ctx.restore()
}
