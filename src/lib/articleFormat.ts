export interface ArticleParts {
  title: string
  subtitle: string
  body: string
}

export interface ImageSuggestion {
  description: string
  terms: string
}

const SUGGESTION_GLOBAL = /\{\{([\s\S]*?)\}\}/g
const IMAGE_LINE = /^\s*\[IMAGE:\s*(.*?)\]\s*$/i

function singleLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').trim()
}

// The AI replies in this shape:
//   TITLE: ...
//   SUBTITLE: ...
//   ---
//   body in markdown
export function parseArticle(raw: string): ArticleParts {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  let title = ''
  let subtitle = ''
  let separatorIndex = -1

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim() === '---') {
      separatorIndex = i
      break
    }
    if (/^TITLE:/i.test(line)) {
      title = line.replace(/^TITLE:\s*/i, '').trim()
    } else if (/^SUBTITLE:/i.test(line)) {
      subtitle = line.replace(/^SUBTITLE:\s*/i, '').trim()
    }
  }

  if (separatorIndex === -1) {
    const bodyLines = lines.filter(
      (line) => !/^TITLE:/i.test(line) && !/^SUBTITLE:/i.test(line),
    )
    return { title, subtitle, body: bodyLines.join('\n').trim() }
  }

  return {
    title,
    subtitle,
    body: lines.slice(separatorIndex + 1).join('\n').trim(),
  }
}

export function composeArticle(parts: ArticleParts): string {
  return `TITLE: ${singleLine(parts.title)}\nSUBTITLE: ${singleLine(parts.subtitle)}\n---\n${parts.body}`
}

// Text that the AI added beyond the author's own thinking is wrapped in {{ }}.
export function listSuggestions(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(SUGGESTION_GLOBAL)) {
    const inner = match[1].trim()
    if (inner.length > 0) found.push(inner)
  }
  return found
}

export function countSuggestions(text: string): number {
  return listSuggestions(text).length
}

export function acceptSuggestions(text: string): string {
  return text.replace(SUGGESTION_GLOBAL, '$1')
}

export function removeSuggestions(text: string): string {
  return text
    .replace(/ ?\{\{[\s\S]*?\}\}/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function extractImageSuggestions(body: string): ImageSuggestion[] {
  const result: ImageSuggestion[] = []
  for (const line of body.split('\n')) {
    const match = IMAGE_LINE.exec(line)
    if (!match) continue
    const [description, terms] = match[1].split('|').map((part) => part.trim())
    if (description) result.push({ description, terms: terms ?? '' })
  }
  return result
}

export function stripImageLines(body: string): string {
  return body
    .split('\n')
    .filter((line) => !IMAGE_LINE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function countWords(text: string): number {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 0
  return trimmed.split(/\s+/).length
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function inlineToHtml(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)(?<!\s)\*(?!\*)/g, '$1<em>$2</em>')
}

// Small markdown subset that Substack keeps when you paste it:
// ## and ### headings, > quotes, - and 1. lists, **bold**, *italic*, paragraphs.
export function markdownToHtml(markdown: string): string {
  const prepared = markdown
    .replace(/\r\n/g, '\n')
    .replace(/^(#{2,3} .*)$/gm, '\n$1\n')

  const blocks = prepared.split(/\n{2,}/)
  const html: string[] = []

  for (const block of blocks) {
    const trimmed = block.trim()
    if (trimmed.length === 0) continue
    const lines = trimmed.split('\n')

    if (/^###\s+/.test(trimmed) && lines.length === 1) {
      html.push(`<h3>${inlineToHtml(trimmed.replace(/^###\s+/, ''))}</h3>`)
    } else if (/^##\s+/.test(trimmed) && lines.length === 1) {
      html.push(`<h2>${inlineToHtml(trimmed.replace(/^##\s+/, ''))}</h2>`)
    } else if (lines.every((line) => /^>\s?/.test(line))) {
      const quote = lines.map((line) => line.replace(/^>\s?/, '')).join(' ')
      html.push(`<blockquote><p>${inlineToHtml(quote)}</p></blockquote>`)
    } else if (lines.every((line) => /^[-*]\s+/.test(line))) {
      const items = lines
        .map((line) => `<li>${inlineToHtml(line.replace(/^[-*]\s+/, ''))}</li>`)
        .join('')
      html.push(`<ul>${items}</ul>`)
    } else if (lines.every((line) => /^\d+[.)]\s+/.test(line))) {
      const items = lines
        .map((line) => `<li>${inlineToHtml(line.replace(/^\d+[.)]\s+/, ''))}</li>`)
        .join('')
      html.push(`<ol>${items}</ol>`)
    } else {
      html.push(`<p>${lines.map(inlineToHtml).join('<br>')}</p>`)
    }
  }

  return html.join('\n')
}
