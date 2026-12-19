import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'

interface MusicSuggestionsProps {
  ideaText: string
}

type SongStatus = 'verified' | 'title_only' | 'unchecked'

interface Song {
  title: string
  artist: string
  why: string
  status: SongStatus
}

const REQUEST_TIMEOUT_MS = 60000
const COPIED_FEEDBACK_MS = 2000

const buttonClass =
  'cursor-pointer border border-[#E7E2D8] bg-[#FAF7F2] px-3 py-1.5 text-sm text-[#1C1917] hover:border-[#1C1917] disabled:cursor-not-allowed disabled:opacity-50'
const primaryButtonClass =
  'cursor-pointer border border-[#1C1917] bg-[#1C1917] px-4 py-2 text-sm text-[#FAF7F2] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'

function statusLabel(status: SongStatus): string {
  if (status === 'verified') return 'Confirmed to exist'
  if (status === 'title_only') return 'Title exists, check the artist'
  return 'Could not be checked'
}

function isSong(value: unknown): value is Song {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.title === 'string' &&
    typeof item.artist === 'string' &&
    typeof item.why === 'string' &&
    (item.status === 'verified' ||
      item.status === 'title_only' ||
      item.status === 'unchecked')
  )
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
    return 'The AI is overloaded right now. Try again in a minute.'
  }
  if (response.status === 429) {
    return `Free AI limit reached, try again later (${response.status}: error=${errField}, reason=${reasonField})`
  }
  if (reasonField === 'no_verified_songs' || reasonField === 'no_songs') {
    return 'No usable songs came back this time. Try again.'
  }
  return `Music suggestions failed (${response.status}: error=${errField}, reason=${reasonField})`
}

export function MusicSuggestions({ ideaText }: MusicSuggestionsProps) {
  const [songs, setSongs] = useState<Song[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)

  const seenRef = useRef<string[]>([])
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    }
  }, [])

  const handleSuggest = useCallback(async () => {
    if (loading) return
    const source = ideaText.trim()
    if (source.length === 0) return

    setLoading(true)
    setError(null)

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      const accessToken = session?.access_token
      if (!accessToken) {
        setError('Music suggestions failed (401: error=unauthorized, reason=missing_session)')
        return
      }

      const response = await fetch('/api/music', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ text: source, avoid: seenRef.current.slice(-20) }),
        signal: controller.signal,
      })

      if (!response.ok) {
        setError(await formatApiError(response))
        return
      }

      const data = (await response.json()) as { suggestions?: unknown }
      const list = Array.isArray(data.suggestions)
        ? data.suggestions.filter(isSong)
        : []
      if (list.length === 0) {
        setError('No usable songs came back this time. Try again.')
        return
      }

      if (!mountedRef.current) return
      setSongs(list)
      seenRef.current = [
        ...seenRef.current,
        ...list.map((song) => `${song.title} - ${song.artist}`),
      ]
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setError('That took too long. Try again.')
      } else {
        setError('Music suggestions failed (network error)')
      }
    } finally {
      clearTimeout(timeoutId)
      if (mountedRef.current) setLoading(false)
    }
  }, [ideaText, loading])

  const handleCopy = useCallback(async (index: number, song: Song) => {
    try {
      await navigator.clipboard.writeText(`${song.title} ${song.artist}`)
      setCopiedIndex(index)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(
        () => setCopiedIndex(null),
        COPIED_FEEDBACK_MS,
      )
    } catch {
      setError('Could not copy. Type the title into Instagram by hand.')
    }
  }, [])

  return (
    <div className="mt-4 space-y-4">
      <p className="max-w-prose text-sm leading-relaxed text-[#57534E]">
        Calm, mature, mostly instrumental tracks that fit the mood of this post.
        Search the title in Instagram's Audio picker when you publish. What shows
        up depends on your account type and country, so if one is missing, try
        the next or use Meta's Sound Collection.
      </p>

      <div>
        <button
          type="button"
          className={primaryButtonClass}
          onClick={() => void handleSuggest()}
          disabled={loading || ideaText.trim().length === 0}
        >
          {loading
            ? 'Finding music...'
            : songs.length > 0
              ? 'Suggest different music'
              : 'Suggest music'}
        </button>
      </div>

      {error ? (
        <p className="text-sm text-[#9A2B1A]" role="alert">
          {error}
        </p>
      ) : null}

      {songs.length > 0 ? (
        <ul className="divide-y divide-[#E7E2D8] border-y border-[#E7E2D8]">
          {songs.map((song, index) => (
            <li
              key={`${song.title}-${song.artist}`}
              className="flex flex-wrap items-start justify-between gap-3 py-3"
            >
              <div className="min-w-0 space-y-1">
                <p className="font-[Georgia,serif] text-base text-[#1C1917]">
                  {song.title}{' '}
                  <span className="text-[#57534E]">by {song.artist}</span>
                </p>
                {song.why ? (
                  <p className="text-sm text-[#57534E]">{song.why}</p>
                ) : null}
                <p className="text-xs text-[#78716C]">{statusLabel(song.status)}</p>
              </div>
              <button
                type="button"
                className={buttonClass}
                onClick={() => void handleCopy(index, song)}
              >
                {copiedIndex === index ? 'Copied' : 'Copy search text'}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
