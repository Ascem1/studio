import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'

export interface PhotoResult {
  id: string
  rawUrl: string
  smallUrl: string
  regularUrl: string
  altDescription: string
  photographerName: string
  photographerUrl: string
  photoUrl: string
  downloadLocation: string
}

interface PhotoPickerProps {
  ideaText: string
  selectedPhoto: PhotoResult | null
  onSelectPhoto: (photo: PhotoResult) => void
}

const COPIED_FEEDBACK_MS = 2000
const UTM_SOURCE = 'studio_app'
const UTM_MEDIUM = 'referral'
const UNSPLASH_HOME_URL = `https://unsplash.com/?utm_source=${UTM_SOURCE}&utm_medium=${UTM_MEDIUM}`

// Persist tracked photo IDs across idea switches within the same browser session.
const trackedPhotoIds = new Set<string>()

function withUtmParams(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    parsed.searchParams.set('utm_source', UTM_SOURCE)
    parsed.searchParams.set('utm_medium', UTM_MEDIUM)
    return parsed.toString()
  } catch {
    return UNSPLASH_HOME_URL
  }
}

async function getAccessToken(): Promise<string | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  return session?.access_token ?? null
}

async function formatTermsError(response: Response): Promise<string> {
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
  return `Could not suggest search terms (${response.status}: error=${errField}, reason=${reasonField})`
}

async function parsePhotoError(response: Response): Promise<string> {
  let errField = ''
  try {
    const body = (await response.json()) as { error?: unknown }
    if (typeof body?.error === 'string') {
      errField = body.error
    }
  } catch {
    errField = ''
  }

  if (errField === 'photo_quota' || response.status === 403 || response.status === 429) {
    return 'Photo search limit reached for this hour, try again later'
  }
  return 'Could not search photos right now. Try again.'
}

export function PhotoCredit({ photo }: { photo: PhotoResult }) {
  const [creditCopied, setCreditCopied] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const isMountedRef = useRef(true)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    setCreditCopied(false)
    setCopyError(null)
  }, [photo.id])

  const handleCopyCredit = useCallback(async () => {
    const plainCredit = `Photo by ${photo.photographerName} on Unsplash`
    setCopyError(null)
    try {
      await navigator.clipboard.writeText(plainCredit)
      if (!isMountedRef.current) return
      setCreditCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null
        if (isMountedRef.current) {
          setCreditCopied(false)
        }
      }, COPIED_FEEDBACK_MS)
    } catch {
      if (isMountedRef.current) {
        setCopyError('Could not copy credit to clipboard.')
      }
    }
  }, [photo.photographerName])

  return (
    <div className="flex flex-col gap-3 text-sm text-[#57534E]">
      <p>
        Photo by{' '}
        <a
          href={withUtmParams(photo.photographerUrl)}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#1C1917] underline underline-offset-4"
        >
          {photo.photographerName}
        </a>{' '}
        on{' '}
        <a
          href={UNSPLASH_HOME_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#1C1917] underline underline-offset-4"
        >
          Unsplash
        </a>
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void handleCopyCredit()}
          className="border border-[#E7E2D8] bg-[#FAF7F2] px-3 py-1.5 text-xs text-[#1C1917] hover:border-[#1C1917] transition-colors cursor-pointer"
        >
          {creditCopied ? 'Copied' : 'Copy credit'}
        </button>
        {copyError && (
          <span role="alert" className="text-xs text-[#991B1B]">
            {copyError}
          </span>
        )}
      </div>
    </div>
  )
}

export function PhotoPicker({
  ideaText,
  selectedPhoto,
  onSelectPhoto,
}: PhotoPickerProps) {
  const [terms, setTerms] = useState<string[]>([])
  const [suggestingTerms, setSuggestingTerms] = useState(false)
  const [termsError, setTermsError] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [photos, setPhotos] = useState<PhotoResult[]>([])
  const [page, setPage] = useState(0)
  const [totalPages, setTotalPages] = useState(0)
  const [rateLimitRemaining, setRateLimitRemaining] = useState<string | null>(
    null,
  )
  const [searching, setSearching] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [hasSearched, setHasSearched] = useState(false)

  const [trackError, setTrackError] = useState<string | null>(null)

  const isMountedRef = useRef(true)
  const trackingInFlightRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const runSearch = useCallback(
    async (searchText: string, targetPage: number, append: boolean) => {
      const trimmed = searchText.trim()
      if (trimmed.length === 0) return

      if (append) {
        setLoadingMore(true)
      } else {
        setSearching(true)
        setActiveQuery(trimmed)
      }
      setSearchError(null)

      try {
        const accessToken = await getAccessToken()
        if (!isMountedRef.current) return
        if (!accessToken) {
          setSearchError('Session expired. Please sign in again.')
          return
        }

        const params = new URLSearchParams({
          q: trimmed,
          page: String(targetPage),
        })
        const response = await fetch(`/api/photos/search?${params.toString()}`, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        })

        if (!isMountedRef.current) return

        if (!response.ok) {
          setSearchError(await parsePhotoError(response))
          return
        }

        const data = (await response.json()) as {
          photos?: unknown
          total_pages?: unknown
          rate_limit_remaining?: unknown
        }

        const nextPhotos = Array.isArray(data.photos)
          ? (data.photos as PhotoResult[])
          : []
        const nextTotalPages =
          typeof data.total_pages === 'number' ? data.total_pages : 0
        const nextRemaining =
          typeof data.rate_limit_remaining === 'string'
            ? data.rate_limit_remaining
            : null

        setPhotos((prev) => (append ? [...prev, ...nextPhotos] : nextPhotos))
        setPage(targetPage)
        setTotalPages(nextTotalPages)
        setRateLimitRemaining(nextRemaining)
        setHasSearched(true)
      } catch {
        if (isMountedRef.current) {
          setSearchError('Could not search photos right now. Try again.')
        }
      } finally {
        if (isMountedRef.current) {
          setSearching(false)
          setLoadingMore(false)
        }
      }
    },
    [],
  )

  const handleSuggestTerms = useCallback(async () => {
    if (suggestingTerms || ideaText.trim().length === 0) return

    setSuggestingTerms(true)
    setTermsError(null)

    try {
      const accessToken = await getAccessToken()
      if (!isMountedRef.current) return
      if (!accessToken) {
        setTermsError('Session expired. Please sign in again.')
        return
      }

      const response = await fetch('/api/photo-terms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ text: ideaText }),
      })

      if (!isMountedRef.current) return

      if (!response.ok) {
        setTermsError(await formatTermsError(response))
        return
      }

      const data = (await response.json()) as { terms?: unknown }
      if (!Array.isArray(data.terms)) {
        setTermsError('Could not suggest search terms (invalid response).')
        return
      }

      const validTerms = data.terms.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      )
      setTerms(validTerms.slice(0, 5))
    } catch {
      if (isMountedRef.current) {
        setTermsError('Could not suggest search terms (network error).')
      }
    } finally {
      if (isMountedRef.current) {
        setSuggestingTerms(false)
      }
    }
  }, [ideaText, suggestingTerms])

  const handleChipClick = useCallback(
    (term: string) => {
      setQuery(term)
      void runSearch(term, 1, false)
    },
    [runSearch],
  )

  const handleSearchSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault()
      if (searching || loadingMore) return
      void runSearch(query, 1, false)
    },
    [loadingMore, query, runSearch, searching],
  )

  const handleLoadMore = useCallback(() => {
    if (searching || loadingMore || !activeQuery || page >= totalPages) return
    void runSearch(activeQuery, page + 1, true)
  }, [activeQuery, loadingMore, page, runSearch, searching, totalPages])

  const trackDownload = useCallback(async (photo: PhotoResult) => {
    if (
      !photo.downloadLocation ||
      trackedPhotoIds.has(photo.id) ||
      trackingInFlightRef.current.has(photo.id)
    ) {
      return
    }

    trackingInFlightRef.current.add(photo.id)
    setTrackError(null)

    try {
      const accessToken = await getAccessToken()
      if (!isMountedRef.current) return
      if (!accessToken) {
        setTrackError('Session expired. Could not register photo selection.')
        return
      }

      const response = await fetch('/api/photos/track', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ downloadLocation: photo.downloadLocation }),
      })

      if (!isMountedRef.current) return

      if (!response.ok) {
        setTrackError(await parsePhotoError(response))
        return
      }

      trackedPhotoIds.add(photo.id)
    } catch {
      if (isMountedRef.current) {
        setTrackError('Could not register photo selection.')
      }
    } finally {
      trackingInFlightRef.current.delete(photo.id)
    }
  }, [])

  const handleSelectPhoto = useCallback(
    (photo: PhotoResult) => {
      onSelectPhoto(photo)
      void trackDownload(photo)
    },
    [onSelectPhoto, trackDownload],
  )

  return (
    <div className="mt-4 space-y-6">
      {/* Suggest search terms */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() => void handleSuggestTerms()}
            disabled={suggestingTerms || ideaText.trim().length === 0}
            className="border border-[#E7E2D8] bg-[#F5F1E9] px-4 py-2 text-sm text-[#1C1917] hover:bg-[#EAE4D7] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {suggestingTerms ? 'Suggesting terms...' : 'Suggest search terms'}
          </button>

          {rateLimitRemaining !== null && (
            <span className="text-xs text-[#78716C]">
              Unsplash requests remaining this hour: {rateLimitRemaining}
            </span>
          )}
        </div>

        {termsError && (
          <p role="alert" className="text-sm text-[#991B1B]">
            {termsError}
          </p>
        )}

        {terms.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {terms.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => handleChipClick(term)}
                disabled={searching || loadingMore}
                className="border border-[#E7E2D8] bg-[#FAF7F2] px-3 py-1.5 text-xs text-[#57534E] hover:border-[#1C1917] hover:text-[#1C1917] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {term}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Search bar */}
      <form onSubmit={handleSearchSubmit} className="flex gap-3">
        <input
          type="text"
          aria-label="Search Unsplash photos"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search Unsplash (e.g. shadow on wall)..."
          className="flex-1 border border-[#E7E2D8] bg-[#FAF7F2] px-3 py-2 text-sm text-[#1C1917] placeholder:text-[#A8A29E] focus:border-[#1C1917] focus:outline-none"
        />
        <button
          type="submit"
          disabled={searching || loadingMore || query.trim().length === 0}
          className="bg-[#1C1917] px-5 py-2 text-sm tracking-wide text-[#FAF7F2] hover:bg-[#292524] disabled:opacity-50 transition-colors cursor-pointer"
        >
          {searching ? 'Searching...' : 'Search'}
        </button>
      </form>

      {searchError && (
        <p role="alert" className="text-sm text-[#991B1B]">
          {searchError}
        </p>
      )}

      {trackError && (
        <p role="alert" className="text-sm text-[#991B1B]">
          {trackError}
        </p>
      )}

      {/* Selected photo preview */}
      {selectedPhoto && (
        <div className="border border-[#E7E2D8] bg-[#F5F1E9] p-5">
          <div className="text-xs uppercase tracking-wider text-[#78716C]">
            Selected photo (4:5 black &amp; white preview)
          </div>

          <div className="mt-4 flex flex-col gap-5 md:flex-row md:items-start">
            <div className="aspect-[4/5] w-full max-w-xs shrink-0 overflow-hidden border border-[#E7E2D8] bg-[#E7E2D8]">
              <img
                src={selectedPhoto.regularUrl}
                alt={selectedPhoto.altDescription || 'Selected Unsplash photo'}
                className="h-full w-full object-cover grayscale contrast-125"
              />
            </div>

            <PhotoCredit photo={selectedPhoto} />
          </div>
        </div>
      )}

      {/* Results grid */}
      {hasSearched && photos.length === 0 && !searching && !searchError && (
        <p className="text-sm text-[#78716C]">
          No photos found for &ldquo;{activeQuery}&rdquo;.
        </p>
      )}

      {photos.length > 0 && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {photos.map((photo) => {
              const isSelected = selectedPhoto?.id === photo.id
              return (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => handleSelectPhoto(photo)}
                  className={`group block overflow-hidden border text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[#1C1917] ring-2 ring-[#1C1917]'
                      : 'border-[#E7E2D8] hover:border-[#78716C]'
                  }`}
                >
                  <div className="aspect-[4/5] w-full overflow-hidden bg-[#F5F1E9]">
                    <img
                      src={photo.smallUrl}
                      alt={photo.altDescription || 'Unsplash photo'}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  </div>
                </button>
              )
            })}
          </div>

          {page < totalPages && (
            <div>
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={loadingMore || searching}
                className="border border-[#E7E2D8] bg-[#F5F1E9] px-4 py-2 text-sm text-[#1C1917] hover:bg-[#EAE4D7] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {loadingMore ? 'Loading...' : 'Load more'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
