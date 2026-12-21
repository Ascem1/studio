import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { runAi } from '../lib/ai'

export type OutputPlatform = 'facebook' | 'notes' | 'caption'

interface OutputCardProps {
  ideaId: string
  userId: string
  platform: OutputPlatform
  title: string
  hint: string
  ideaText: string
  extraInput?: string
  copySuffix?: string
  limit?: number
  controls?: ReactNode
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

const AUTOSAVE_DELAY_MS = 800
const RETRY_DELAY_MS = 2500
const COPIED_FEEDBACK_MS = 2000

const buttonClass =
  'cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-sm text-[#E9E4D8] hover:border-[#2F7A8F] disabled:cursor-not-allowed disabled:opacity-50'
const primaryClass =
  'cursor-pointer border border-[#2F7A8F] bg-[#2F7A8F] px-5 py-2 text-sm text-white hover:bg-[#3C8DA3] disabled:cursor-not-allowed disabled:opacity-50'

function saveLabel(state: SaveState): string {
  if (state === 'saving') return 'Saving...'
  if (state === 'saved') return 'Saved'
  if (state === 'error') return 'Not saved, retrying'
  return ''
}

export function OutputCard({
  ideaId,
  userId,
  platform,
  title,
  hint,
  ideaText,
  extraInput,
  copySuffix,
  limit,
  controls,
}: OutputCardProps) {
  const [text, setText] = useState('')
  const [exists, setExists] = useState(false)
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [copied, setCopied] = useState(false)

  const mountedRef = useRef(true)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<string | null>(null)
  const persistRef = useRef<(value: string) => Promise<boolean>>(async () => false)

  const persist = useCallback(
    async (value: string): Promise<boolean> => {
      if (mountedRef.current) setSaveState('saving')
      const { error: upsertError } = await supabase.from('outputs').upsert(
        {
          user_id: userId,
          idea_id: ideaId,
          platform,
          body: value,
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
            if (pending !== null) void persistRef.current(pending)
          }, RETRY_DELAY_MS)
        }
        return false
      }
      if (pendingRef.current === value) pendingRef.current = null
      if (mountedRef.current) {
        setSaveState('saved')
        setExists(true)
      }
      return true
    },
    [ideaId, userId, platform],
  )

  useEffect(() => {
    persistRef.current = persist
  }, [persist])

  const queueSave = useCallback((value: string) => {
    pendingRef.current = value
    setSaveState('saving')
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      void persistRef.current(value)
    }, AUTOSAVE_DELAY_MS)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    void (async () => {
      const { data, error: loadError } = await supabase
        .from('outputs')
        .select('body')
        .eq('idea_id', ideaId)
        .eq('platform', platform)
        .maybeSingle()
      if (cancelled) return
      if (loadError) {
        setError(`Could not load the saved version (${loadError.message})`)
      } else if (data && typeof data.body === 'string' && data.body.length > 0) {
        setText(data.body)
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
      if (pending !== null) void persistRef.current(pending)
    }
  }, [ideaId, platform])

  const generate = useCallback(async () => {
    const source = ideaText.trim()
    if (generating || source.length === 0) return
    setConfirming(false)
    setGenerating(true)
    setError(null)
    const payload = extraInput ? `${source}\n\n${extraInput}` : source
    const result = await runAi(platform, payload)
    if (mountedRef.current) setGenerating(false)
    if (!result.ok) {
      if (mountedRef.current) setError(result.message)
      return
    }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    if (mountedRef.current) setText(result.edited)
    pendingRef.current = result.edited
    await persistRef.current(result.edited)
  }, [generating, ideaText, extraInput, platform])

  const handleGenerateClick = useCallback(() => {
    if (exists && text.trim().length > 0 && !confirming) {
      setConfirming(true)
      return
    }
    void generate()
  }, [exists, text, confirming, generate])

  const handleCopy = useCallback(async () => {
    try {
      const full = copySuffix ? `${text.trimEnd()}\n\n${copySuffix}` : text
      await navigator.clipboard.writeText(full)
      setCopied(true)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
    } catch {
      setError('Could not copy. Select the text and copy it by hand.')
    }
  }, [text, copySuffix])

  const over = limit !== undefined && text.length > limit

  return (
    <div className="space-y-3">
      <div>
        <h3 className="font-[Georgia,serif] text-lg font-normal text-[#E9E4D8]">{title}</h3>
        <p className="mt-1 max-w-prose text-sm text-[#8795A0]">{hint}</p>
      </div>

      {controls}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={primaryClass}
          onClick={handleGenerateClick}
          disabled={generating || ideaText.trim().length === 0}
        >
          {generating
            ? 'Writing... up to a minute'
            : exists && text.trim().length > 0
              ? 'Write a new version'
              : 'Write it'}
        </button>
        {confirming && !generating ? (
          <span className="flex flex-wrap items-center gap-2 text-sm text-[#E9E4D8]">
            This replaces what is here.
            <button type="button" className={buttonClass} onClick={() => void generate()}>
              Replace
            </button>
            <button type="button" className={buttonClass} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </span>
        ) : null}
        {saveLabel(saveState) ? (
          <span className="text-sm text-[#8795A0]">{saveLabel(saveState)}</span>
        ) : null}
      </div>

      {error ? (
        <p className="text-sm text-[#F28B82]" role="alert">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="text-sm text-[#8795A0]">Loading...</p>
      ) : exists || text ? (
        <div className="space-y-2">
          <textarea
            className="min-h-[12rem] w-full resize-y border border-[#2A3841] bg-[#16222A] p-4 font-[Georgia,serif] text-lg leading-8 text-[#E9E4D8] focus:border-[#D4A24A] focus:outline-none"
            value={text}
            onChange={(event) => {
              setText(event.target.value)
              queueSave(event.target.value)
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className={`text-sm ${over ? 'text-[#F28B82]' : 'text-[#8795A0]'}`}>
              {text.length}
              {limit !== undefined ? ` of ${limit} characters` : ' characters'}
            </span>
            <button type="button" className={buttonClass} onClick={() => void handleCopy()}>
              {copied ? 'Copied' : copySuffix ? 'Copy with photo credit' : 'Copy'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
