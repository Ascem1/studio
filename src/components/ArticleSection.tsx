import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import {
  acceptSuggestions,
  composeArticle,
  countSuggestions,
  countWords,
  extractImageSuggestions,
  listSuggestions,
  markdownToHtml,
  parseArticle,
  removeSuggestions,
  stripImageLines,
  type ArticleParts,
} from '../lib/articleFormat'

interface ArticleSectionProps {
  ideaId: string
  userId: string
  ideaText: string
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'
type CopyKey = 'title' | 'subtitle' | 'body'

const PLATFORM = 'article'
const AUTOSAVE_DELAY_MS = 800
const RETRY_DELAY_MS = 2500
const GENERATE_TIMEOUT_MS = 120000
const COPIED_FEEDBACK_MS = 2000

const buttonClass =
  'cursor-pointer border border-[#E7E2D8] bg-[#FAF7F2] px-3 py-1.5 text-sm text-[#1C1917] hover:border-[#1C1917] disabled:cursor-not-allowed disabled:opacity-50'
const primaryButtonClass =
  'cursor-pointer border border-[#1C1917] bg-[#1C1917] px-4 py-2 text-sm text-[#FAF7F2] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'
const fieldClass =
  'w-full border border-[#E7E2D8] bg-[#FAF7F2] px-3 py-2 text-[#1C1917] focus:border-[#1C1917] focus:outline-none'

function saveLabel(state: SaveState): string {
  if (state === 'saving') return 'Saving...'
  if (state === 'saved') return 'Saved'
  if (state === 'error') return 'Not saved, retrying'
  return ''
}

async function formatApiError(response: Response): Promise<string> {
  let errBody: { error?: unknown; reason?: unknown } | null = null
  try {
    errBody = (await response.json()) as { error?: unknown; reason?: unknown }
  } catch {
    errBody = null
  }
  const errField = typeof errBody?.error === 'string' ? errBody.error : 'unknown'
  const reasonField =
    typeof errBody?.reason === 'string' ? errBody.reason : 'unknown'

  if (errField === 'ai_busy') {
    return 'The AI is overloaded right now. Your text is safe, try again in a minute.'
  }
  if (response.status === 429) {
    return `Free AI limit reached, try again later (${response.status}: error=${errField}, reason=${reasonField})`
  }
  return `AI failed, your text is safe (${response.status}: error=${errField}, reason=${reasonField})`
}

async function copyRich(html: string, plain: string): Promise<void> {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    const item = new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([plain], { type: 'text/plain' }),
    })
    await navigator.clipboard.write([item])
    return
  }
  await navigator.clipboard.writeText(plain)
}

export function ArticleSection({ ideaId, userId, ideaText }: ArticleSectionProps) {
  const [title, setTitle] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [body, setBody] = useState('')
  const [exists, setExists] = useState(false)
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [confirmRegenerate, setConfirmRegenerate] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [copied, setCopied] = useState<CopyKey | null>(null)
  const [copyNote, setCopyNote] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<ArticleParts | null>(null)
  const persistRef = useRef<(parts: ArticleParts) => Promise<boolean>>(
    async () => false,
  )

  const persist = useCallback(
    async (parts: ArticleParts): Promise<boolean> => {
      if (mountedRef.current) setSaveState('saving')

      const { error: upsertError } = await supabase.from('outputs').upsert(
        {
          user_id: userId,
          idea_id: ideaId,
          platform: PLATFORM,
          body: composeArticle(parts),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'idea_id,platform' },
      )

      if (upsertError) {
        if (mountedRef.current) {
          setSaveState('error')
          if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
          retryTimerRef.current = setTimeout(() => {
            const pending = pendingRef.current
            if (pending) void persistRef.current(pending)
          }, RETRY_DELAY_MS)
        }
        return false
      }

      if (pendingRef.current === parts) pendingRef.current = null
      if (mountedRef.current) {
        setSaveState('saved')
        setExists(true)
      }
      return true
    },
    [ideaId, userId],
  )

  useEffect(() => {
    persistRef.current = persist
  }, [persist])

  const queueSave = useCallback((parts: ArticleParts) => {
    pendingRef.current = parts
    setSaveState('saving')
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      void persistRef.current(parts)
    }, AUTOSAVE_DELAY_MS)
  }, [])

  // Load the saved article, and flush any unsaved edit when leaving the idea.
  useEffect(() => {
    mountedRef.current = true
    let cancelled = false

    void (async () => {
      const { data, error: loadError } = await supabase
        .from('outputs')
        .select('body')
        .eq('idea_id', ideaId)
        .eq('platform', PLATFORM)
        .maybeSingle()

      if (cancelled) return
      if (loadError) {
        setError(`Could not load the saved article (${loadError.message})`)
        setLoading(false)
        return
      }
      if (data && typeof data.body === 'string' && data.body.length > 0) {
        const parts = parseArticle(data.body)
        setTitle(parts.title)
        setSubtitle(parts.subtitle)
        setBody(parts.body)
        setExists(true)
      }
      setLoading(false)
    })()

    return () => {
      cancelled = true
      mountedRef.current = false
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      const pending = pendingRef.current
      if (pending) void persistRef.current(pending)
    }
  }, [ideaId])

  const applyParts = useCallback(
    (parts: ArticleParts) => {
      setTitle(parts.title)
      setSubtitle(parts.subtitle)
      setBody(parts.body)
      queueSave(parts)
    },
    [queueSave],
  )

  const handleGenerate = useCallback(async () => {
    if (generating) return
    const source = ideaText.trim()
    if (source.length === 0) return

    setConfirmRegenerate(false)
    setGenerating(true)
    setError(null)
    setCopyNote(null)

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), GENERATE_TIMEOUT_MS)

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      const accessToken = session?.access_token
      if (!accessToken) {
        setError(
          'AI failed, your text is safe (401: error=unauthorized, reason=missing_session)',
        )
        return
      }

      const response = await fetch('/api/edit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ text: source, mode: 'article' }),
        signal: controller.signal,
      })

      if (!response.ok) {
        setError(await formatApiError(response))
        return
      }

      const data = (await response.json()) as { edited?: unknown }
      if (typeof data.edited !== 'string' || data.edited.trim().length === 0) {
        setError(
          'AI failed, your text is safe (error=invalid_response, reason=empty_reply)',
        )
        return
      }

      const parts = parseArticle(data.edited)
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
      if (mountedRef.current) {
        setTitle(parts.title)
        setSubtitle(parts.subtitle)
        setBody(parts.body)
      }
      pendingRef.current = parts
      await persistRef.current(parts)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setError('The AI took too long. Your text is safe, try again.')
      } else {
        setError('AI failed, your text is safe (network error)')
      }
    } finally {
      clearTimeout(timeoutId)
      if (mountedRef.current) setGenerating(false)
    }
  }, [generating, ideaText])

  const handleGenerateClick = useCallback(() => {
    if (exists && !confirmRegenerate) {
      setConfirmRegenerate(true)
      return
    }
    void handleGenerate()
  }, [exists, confirmRegenerate, handleGenerate])

  const suggestions = useMemo(
    () => [
      ...listSuggestions(title),
      ...listSuggestions(subtitle),
      ...listSuggestions(body),
    ],
    [title, subtitle, body],
  )
  const unresolved =
    countSuggestions(title) + countSuggestions(subtitle) + countSuggestions(body)
  const images = useMemo(() => extractImageSuggestions(body), [body])
  const wordCount = useMemo(
    () => countWords(acceptSuggestions(stripImageLines(body))),
    [body],
  )

  const handleAcceptAll = useCallback(() => {
    applyParts({
      title: acceptSuggestions(title),
      subtitle: acceptSuggestions(subtitle),
      body: acceptSuggestions(body),
    })
  }, [applyParts, title, subtitle, body])

  const handleRemoveAll = useCallback(() => {
    applyParts({
      title: removeSuggestions(title),
      subtitle: removeSuggestions(subtitle),
      body: removeSuggestions(body),
    })
  }, [applyParts, title, subtitle, body])

  const flashCopied = useCallback((key: CopyKey) => {
    setCopied(key)
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = setTimeout(() => setCopied(null), COPIED_FEEDBACK_MS)
  }, [])

  const handleCopy = useCallback(
    async (key: CopyKey) => {
      try {
        if (key === 'title') {
          await navigator.clipboard.writeText(acceptSuggestions(title))
        } else if (key === 'subtitle') {
          await navigator.clipboard.writeText(acceptSuggestions(subtitle))
        } else {
          const clean = acceptSuggestions(stripImageLines(body))
          await copyRich(markdownToHtml(clean), clean)
        }
        setCopyNote(
          unresolved > 0
            ? `Copied, but ${unresolved} suggested addition${unresolved === 1 ? ' is' : 's are'} still unreviewed and included as plain text.`
            : null,
        )
        flashCopied(key)
      } catch {
        setError('Could not copy to the clipboard. Select the text and copy it by hand.')
      }
    },
    [title, subtitle, body, unresolved, flashCopied],
  )

  const canGenerate = ideaText.trim().length > 0 && !generating

  return (
    <div className="mt-4 space-y-5">
      <p className="max-w-prose text-sm leading-relaxed text-[#57534E]">
        Develops this idea into a full article: title, subtitle, sections and
        image suggestions. Anything the AI adds that you did not say is marked
        with {'{{double braces}}'} so you can keep or remove it.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={primaryButtonClass}
          onClick={handleGenerateClick}
          disabled={!canGenerate}
        >
          {generating
            ? 'Writing... this can take up to a minute'
            : exists
              ? 'Regenerate article'
              : 'Write article'}
        </button>
        {confirmRegenerate && !generating ? (
          <span className="flex flex-wrap items-center gap-2 text-sm text-[#1C1917]">
            This replaces the current article.
            <button type="button" className={buttonClass} onClick={() => void handleGenerate()}>
              Replace
            </button>
            <button
              type="button"
              className={buttonClass}
              onClick={() => setConfirmRegenerate(false)}
            >
              Cancel
            </button>
          </span>
        ) : null}
        {saveLabel(saveState) ? (
          <span className="text-sm text-[#78716C]">{saveLabel(saveState)}</span>
        ) : null}
      </div>

      {error ? (
        <p className="text-sm text-[#9A2B1A]" role="alert">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="text-sm text-[#78716C]">Loading...</p>
      ) : exists || title || body ? (
        <div className="space-y-5">
          {unresolved > 0 ? (
            <div className="space-y-3 border border-[#C9A227] bg-[#FBF6E4] p-4">
              <p className="text-sm text-[#1C1917]">
                {unresolved} suggested addition{unresolved === 1 ? '' : 's'} to
                review. These are ideas the AI added that you did not write.
              </p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-[#57534E]">
                {suggestions.map((item, index) => (
                  <li key={`${index}-${item.slice(0, 24)}`}>
                    {item.length > 180 ? `${item.slice(0, 180)}...` : item}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonClass} onClick={handleAcceptAll}>
                  Keep all
                </button>
                <button type="button" className={buttonClass} onClick={handleRemoveAll}>
                  Remove all
                </button>
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-sm text-[#57534E]" htmlFor={`article-title-${ideaId}`}>
                Title
              </label>
              <button type="button" className={buttonClass} onClick={() => void handleCopy('title')}>
                {copied === 'title' ? 'Copied' : 'Copy title'}
              </button>
            </div>
            <input
              id={`article-title-${ideaId}`}
              type="text"
              className={`${fieldClass} font-[Georgia,serif] text-xl`}
              value={title}
              onChange={(event) =>
                applyParts({ title: event.target.value, subtitle, body })
              }
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-sm text-[#57534E]" htmlFor={`article-subtitle-${ideaId}`}>
                Subtitle
              </label>
              <button type="button" className={buttonClass} onClick={() => void handleCopy('subtitle')}>
                {copied === 'subtitle' ? 'Copied' : 'Copy subtitle'}
              </button>
            </div>
            <input
              id={`article-subtitle-${ideaId}`}
              type="text"
              className={`${fieldClass} font-[Georgia,serif] text-base`}
              value={subtitle}
              onChange={(event) =>
                applyParts({ title, subtitle: event.target.value, body })
              }
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-sm text-[#57534E]" htmlFor={`article-body-${ideaId}`}>
                Article, {wordCount} words
              </label>
              <button type="button" className={buttonClass} onClick={() => void handleCopy('body')}>
                {copied === 'body' ? 'Copied' : 'Copy article'}
              </button>
            </div>
            <textarea
              id={`article-body-${ideaId}`}
              className={`${fieldClass} min-h-[28rem] resize-y font-[Georgia,serif] text-lg leading-8`}
              value={body}
              onChange={(event) =>
                applyParts({ title, subtitle, body: event.target.value })
              }
            />
            <p className="text-xs text-[#78716C]">
              Use ## for headings, &gt; for a quote, - for lists, **bold** and
              *italic*. Copying keeps this formatting when you paste into
              Substack. Image suggestion lines are left out of the copy.
            </p>
          </div>

          {copyNote ? <p className="text-sm text-[#9A2B1A]">{copyNote}</p> : null}

          {images.length > 0 ? (
            <div className="space-y-2">
              <p className="text-sm text-[#57534E]">Image suggestions</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-[#1C1917]">
                {images.map((image, index) => (
                  <li key={`${index}-${image.description.slice(0, 24)}`}>
                    {image.description}
                    {image.terms ? (
                      <span className="text-[#78716C]"> Search: {image.terms}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
