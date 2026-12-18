import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'

export type IdeaStatus = 'inbox' | 'archived'

export interface Idea {
  id: string
  user_id: string
  body: string
  status: IdeaStatus
  created_at: string
  updated_at: string
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

interface InboxProps {
  userId: string
  onSignOut: () => Promise<void> | void
}

const AUTOSAVE_DELAY_MS = 800
const RETRY_DELAY_MS = 2500

function getIdeaTitle(body: string): string {
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)

  return firstLine || 'Untitled idea'
}

function formatIdeaDate(isoString: string): string {
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function sortByNewestEdited(items: Idea[]): Idea[] {
  return [...items].sort(
    (a, b) =>
      new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
  )
}

export function Inbox({ userId, onSignOut }: InboxProps) {
  const [ideas, setIdeas] = useState<Idea[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const [activeTab, setActiveTab] = useState<IdeaStatus>('inbox')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draftBody, setDraftBody] = useState('')
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [serverStatus, setServerStatus] = useState<'idle' | 'testing' | 'ok' | 'error'>('idle')
  const [serverErrorDetail, setServerErrorDetail] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [mutatingStatus, setMutatingStatus] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Track latest unsaved draft per idea so switching ideas or retrying never loses text.
  const pendingDraftsRef = useRef<Map<string, string>>(new Map())
  const lastSavedBodyRef = useRef<Map<string, string>>(new Map())
  const selectedIdRef = useRef<string | null>(null)
  const isMountedRef = useRef(true)
  const saveIdeaBodyRef = useRef<
    ((ideaId: string, bodyToSave: string) => Promise<boolean>) | null
  >(null)

  useEffect(() => {
    selectedIdRef.current = selectedId
  }, [selectedId])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current)
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
    }
  }, [])

  const clearTimers = useCallback(() => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    supabase
      .from('ideas')
      .select('id, user_id, body, status, created_at, updated_at')
      .order('updated_at', { ascending: false })
      .then(({ data, error }) => {
        if (cancelled || !isMountedRef.current) return

        if (error) {
          setLoadError(error.message)
          setLoading(false)
          return
        }

        const rows = sortByNewestEdited((data ?? []) as Idea[])
        for (const row of rows) {
          lastSavedBodyRef.current.set(row.id, row.body)
        }
        setIdeas(rows)
        setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  const saveIdeaBody = useCallback(async (ideaId: string, bodyToSave: string) => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }

    if (isMountedRef.current && selectedIdRef.current === ideaId) {
      setSaveState('saving')
    }

    const nowIso = new Date().toISOString()
    const { data, error } = await supabase
      .from('ideas')
      .update({ body: bodyToSave, updated_at: nowIso })
      .eq('id', ideaId)
      .select('id, user_id, body, status, created_at, updated_at')
      .single()

    if (!isMountedRef.current) return false

    if (error) {
      if (selectedIdRef.current === ideaId) {
        setSaveState('error')
      }
      // Keep the latest text in pendingDraftsRef and retry automatically.
      retryTimerRef.current = setTimeout(() => {
        const latestPending = pendingDraftsRef.current.get(ideaId)
        if (latestPending !== undefined) {
          void saveIdeaBodyRef.current?.(ideaId, latestPending)
        }
      }, RETRY_DELAY_MS)
      return false
    }

    const updatedRow = data as Idea
    lastSavedBodyRef.current.set(ideaId, bodyToSave)

    const currentPending = pendingDraftsRef.current.get(ideaId)
    if (currentPending === bodyToSave) {
      pendingDraftsRef.current.delete(ideaId)
      if (selectedIdRef.current === ideaId) {
        setSaveState('saved')
      }
    }

    setIdeas((prev) =>
      sortByNewestEdited(
        prev.map((item) =>
          item.id === ideaId
            ? {
                ...updatedRow,
                body:
                  pendingDraftsRef.current.get(ideaId) ?? updatedRow.body,
              }
            : item,
        ),
      ),
    )

    return true
  }, [])

  useEffect(() => {
    saveIdeaBodyRef.current = saveIdeaBody
  }, [saveIdeaBody])

  const flushIdea = useCallback(
    async (ideaId: string | null) => {
      if (!ideaId) return
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current)
        autosaveTimerRef.current = null
      }
      const pending = pendingDraftsRef.current.get(ideaId)
      if (pending === undefined) return
      if (lastSavedBodyRef.current.get(ideaId) === pending) {
        pendingDraftsRef.current.delete(ideaId)
        return
      }
      await saveIdeaBody(ideaId, pending)
    },
    [saveIdeaBody],
  )

  const openIdea = useCallback(
    async (idea: Idea) => {
      if (selectedIdRef.current === idea.id) return

      const previousId = selectedIdRef.current
      if (previousId) {
        void flushIdea(previousId)
      }

      setActionError(null)
      setConfirmingDelete(false)
      setSelectedId(idea.id)

      const unsaved = pendingDraftsRef.current.get(idea.id)
      const initialBody = unsaved !== undefined ? unsaved : idea.body
      setDraftBody(initialBody)
      setSaveState(unsaved !== undefined ? 'error' : 'idle')
    },
    [flushIdea],
  )

  const handleBackToList = useCallback(() => {
    const currentId = selectedIdRef.current
    if (currentId) {
      void flushIdea(currentId)
    }
    setConfirmingDelete(false)
    setSelectedId(null)
    setSaveState('idle')
  }, [flushIdea])

  const handleTabChange = useCallback(
    (tab: IdeaStatus) => {
      if (tab === activeTab) return
      const currentId = selectedIdRef.current
      if (currentId) {
        void flushIdea(currentId)
      }
      setActiveTab(tab)
      setSelectedId(null)
      setConfirmingDelete(false)
      setActionError(null)
      setSaveState('idle')
    },
    [activeTab, flushIdea],
  )

  const handleNewIdea = useCallback(async () => {
    if (creating) return
    setCreating(true)
    setActionError(null)

    const previousId = selectedIdRef.current
    if (previousId) {
      void flushIdea(previousId)
    }

    const { data, error } = await supabase
      .from('ideas')
      .insert({
        user_id: userId,
        body: '',
        status: 'inbox',
      })
      .select('id, user_id, body, status, created_at, updated_at')
      .single()

    if (!isMountedRef.current) return

    setCreating(false)

    if (error) {
      setActionError(error.message)
      return
    }

    const created = data as Idea
    lastSavedBodyRef.current.set(created.id, created.body)
    setIdeas((prev) => sortByNewestEdited([created, ...prev]))
    setActiveTab('inbox')
    setConfirmingDelete(false)
    setSelectedId(created.id)
    setDraftBody('')
    setSaveState('idle')

    requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }, [creating, flushIdea, userId])

  const handleBodyChange = useCallback(
    (nextBody: string) => {
      const ideaId = selectedIdRef.current
      if (!ideaId) return

      setDraftBody(nextBody)
      pendingDraftsRef.current.set(ideaId, nextBody)
      setSaveState('saving')

      const nowIso = new Date().toISOString()
      setIdeas((prev) =>
        sortByNewestEdited(
          prev.map((item) =>
            item.id === ideaId
              ? { ...item, body: nextBody, updated_at: nowIso }
              : item,
          ),
        ),
      )

      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current)
      }
      autosaveTimerRef.current = setTimeout(() => {
        autosaveTimerRef.current = null
        const latest = pendingDraftsRef.current.get(ideaId)
        if (latest !== undefined) {
          void saveIdeaBody(ideaId, latest)
        }
      }, AUTOSAVE_DELAY_MS)
    },
    [saveIdeaBody],
  )

  const handleEditorBlur = useCallback(() => {
    const ideaId = selectedIdRef.current
    if (ideaId) {
      void flushIdea(ideaId)
    }
  }, [flushIdea])

  const handleUpdateStatus = useCallback(
    async (nextStatus: IdeaStatus) => {
      const ideaId = selectedIdRef.current
      if (!ideaId || mutatingStatus) return

      setMutatingStatus(true)
      setActionError(null)
      setConfirmingDelete(false)
      clearTimers()

      const latestBody = pendingDraftsRef.current.get(ideaId) ?? draftBody
      const nowIso = new Date().toISOString()

      const { data, error } = await supabase
        .from('ideas')
        .update({
          body: latestBody,
          status: nextStatus,
          updated_at: nowIso,
        })
        .eq('id', ideaId)
        .select('id, user_id, body, status, created_at, updated_at')
        .single()

      if (!isMountedRef.current) return
      setMutatingStatus(false)

      if (error) {
        setActionError(error.message)
        return
      }

      const updated = data as Idea
      lastSavedBodyRef.current.set(ideaId, updated.body)
      pendingDraftsRef.current.delete(ideaId)

      setIdeas((prev) =>
        sortByNewestEdited(
          prev.map((item) => (item.id === ideaId ? updated : item)),
        ),
      )
      setSelectedId(null)
      setSaveState('idle')
    },
    [clearTimers, draftBody, mutatingStatus],
  )

  const handleDeletePermanently = useCallback(async () => {
    const ideaId = selectedIdRef.current
    if (!ideaId || deleting) return

    setDeleting(true)
    setActionError(null)
    clearTimers()

    const { error } = await supabase.from('ideas').delete().eq('id', ideaId)

    if (!isMountedRef.current) return
    setDeleting(false)

    if (error) {
      setActionError(error.message)
      return
    }

    pendingDraftsRef.current.delete(ideaId)
    lastSavedBodyRef.current.delete(ideaId)
    setIdeas((prev) => prev.filter((item) => item.id !== ideaId))
    setConfirmingDelete(false)
    setSelectedId(null)
    setSaveState('idle')
  }, [clearTimers, deleting])

  const handleSignOutClick = useCallback(async () => {
    const currentId = selectedIdRef.current
    if (currentId) {
      await flushIdea(currentId)
    }
    await onSignOut()
  }, [flushIdea, onSignOut])

  const handleTestServer = useCallback(async () => {
    setServerStatus('testing')
    setServerErrorDetail(null)
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()

      const accessToken = session?.access_token
      if (!accessToken) {
        setServerErrorDetail('no session')
        setServerStatus('error')
        return
      }

      const response = await fetch('/api/health', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })

      if (!response.ok) {
        let reason: string | undefined
        try {
          const errData = (await response.json()) as {
            reason?: string
            error?: string
          }
          reason = errData.reason ?? errData.error
        } catch {
          // Response body was not JSON.
        }
        setServerErrorDetail(
          reason ? `${response.status} ${reason}` : `${response.status}`,
        )
        setServerStatus('error')
        return
      }

      const data = (await response.json()) as { ok?: boolean; reason?: string }
      if (data.ok) {
        setServerStatus('ok')
      } else {
        setServerErrorDetail(
          data.reason ? `${response.status} ${data.reason}` : `${response.status}`,
        )
        setServerStatus('error')
      }
    } catch {
      setServerErrorDetail('request failed')
      setServerStatus('error')
    }
  }, [])

  const visibleIdeas = useMemo(
    () => ideas.filter((item) => item.status === activeTab),
    [ideas, activeTab],
  )

  const selectedIdea = useMemo(
    () => ideas.find((item) => item.id === selectedId) ?? null,
    [ideas, selectedId],
  )

  const saveStatusLabel =
    saveState === 'saving'
      ? 'Saving...'
      : saveState === 'saved'
        ? 'Saved'
        : saveState === 'error'
          ? 'Not saved, retrying'
          : ''

  return (
    <main className="min-h-screen bg-[#FAF7F2] text-[#1C1917] flex flex-col">
      <header className="border-b border-[#E7E2D8] px-6 py-5 md:px-10">
        <div className="mx-auto flex max-w-6xl items-baseline justify-between">
          <h1 className="font-[Georgia,serif] text-2xl font-normal tracking-tight">
            {activeTab === 'inbox' ? 'Inbox' : 'Archived'}
          </h1>
          <div className="flex items-baseline gap-4">
            <div className="flex items-baseline gap-2">
              <button
                type="button"
                onClick={handleTestServer}
                disabled={serverStatus === 'testing'}
                className="text-sm text-[#57534E] hover:text-[#1C1917] underline underline-offset-4 disabled:opacity-50 cursor-pointer"
              >
                {serverStatus === 'testing' ? 'Testing...' : 'Test server'}
              </button>
              {serverStatus === 'ok' && (
                <span className="text-xs text-[#57534E]">Server OK</span>
              )}
              {serverStatus === 'error' && (
                <span className="text-xs text-red-700">
                  {serverErrorDetail
                    ? `Server error (${serverErrorDetail})`
                    : 'Server error'}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleSignOutClick}
              className="text-sm text-[#57534E] hover:text-[#1C1917] underline underline-offset-4 cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col md:flex-row">
        {/* Left column: list */}
        <aside
          className={`w-full border-[#E7E2D8] px-6 py-8 md:w-80 md:shrink-0 md:border-r md:px-8 ${
            selectedIdea ? 'hidden md:block' : 'block'
          }`}
        >
          <button
            type="button"
            onClick={handleNewIdea}
            disabled={creating}
            className="w-full bg-[#1C1917] px-4 py-2.5 text-sm tracking-wide text-[#FAF7F2] hover:bg-[#292524] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {creating ? 'Creating...' : 'New idea'}
          </button>

          <nav
            aria-label="Idea status"
            className="mt-7 flex gap-6 border-b border-[#E7E2D8] pb-3 text-sm"
          >
            <button
              type="button"
              onClick={() => handleTabChange('inbox')}
              className={`cursor-pointer pb-1 transition-colors ${
                activeTab === 'inbox'
                  ? 'border-b border-[#1C1917] text-[#1C1917]'
                  : 'text-[#78716C] hover:text-[#1C1917]'
              }`}
            >
              Inbox
            </button>
            <button
              type="button"
              onClick={() => handleTabChange('archived')}
              className={`cursor-pointer pb-1 transition-colors ${
                activeTab === 'archived'
                  ? 'border-b border-[#1C1917] text-[#1C1917]'
                  : 'text-[#78716C] hover:text-[#1C1917]'
              }`}
            >
              Archived
            </button>
          </nav>

          {loadError && (
            <p role="alert" className="mt-6 text-sm text-[#991B1B]">
              {loadError}
            </p>
          )}

          {loading ? (
            <p className="mt-8 text-sm text-[#78716C]">Loading...</p>
          ) : visibleIdeas.length === 0 ? (
            <p className="mt-8 text-sm leading-relaxed text-[#78716C]">
              {activeTab === 'inbox'
                ? 'No ideas in your inbox yet.'
                : 'No archived ideas.'}
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-[#E7E2D8]">
              {visibleIdeas.map((idea) => {
                const isSelected = idea.id === selectedId
                return (
                  <li key={idea.id}>
                    <button
                      type="button"
                      onClick={() => openIdea(idea)}
                      className={`w-full py-4 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#F2EDE4] -mx-3 px-3'
                          : 'hover:bg-[#F5F1E9] -mx-3 px-3'
                      }`}
                    >
                      <div className="font-[Georgia,serif] text-base leading-snug text-[#1C1917] truncate">
                        {getIdeaTitle(idea.body)}
                      </div>
                      <div className="mt-1 text-xs text-[#78716C]">
                        {formatIdeaDate(idea.updated_at)}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>

        {/* Right column: editor */}
        <section
          className={`flex-1 flex-col px-6 py-8 md:px-14 md:py-10 ${
            selectedIdea ? 'flex' : 'hidden md:flex'
          }`}
        >
          {!selectedIdea ? (
            <div className="flex flex-1 items-center justify-center py-20">
              <p className="font-[Georgia,serif] text-lg text-[#78716C]">
                Select an idea or start a new one.
              </p>
            </div>
          ) : (
            <div className="flex flex-1 flex-col">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E7E2D8] pb-4">
                <div className="flex items-center gap-5">
                  <button
                    type="button"
                    onClick={handleBackToList}
                    className="text-sm text-[#57534E] hover:text-[#1C1917] underline underline-offset-4 cursor-pointer md:hidden"
                  >
                    Back
                  </button>
                  <span
                    aria-live="polite"
                    className={`text-xs ${
                      saveState === 'error'
                        ? 'text-[#991B1B]'
                        : 'text-[#78716C]'
                    }`}
                  >
                    {saveStatusLabel}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-5 text-sm">
                  {selectedIdea.status === 'inbox' ? (
                    <button
                      type="button"
                      onClick={() => handleUpdateStatus('archived')}
                      disabled={mutatingStatus || deleting}
                      className="text-[#57534E] hover:text-[#1C1917] underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                    >
                      Archive
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleUpdateStatus('inbox')}
                      disabled={mutatingStatus || deleting}
                      className="text-[#57534E] hover:text-[#1C1917] underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                    >
                      Restore
                    </button>
                  )}

                  {!confirmingDelete ? (
                    <button
                      type="button"
                      onClick={() => setConfirmingDelete(true)}
                      disabled={mutatingStatus || deleting}
                      className="text-[#78716C] hover:text-[#991B1B] underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                    >
                      Delete permanently
                    </button>
                  ) : (
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-[#57534E]">
                        Delete permanently?
                      </span>
                      <button
                        type="button"
                        onClick={handleDeletePermanently}
                        disabled={deleting}
                        className="text-xs text-[#991B1B] hover:underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                      >
                        {deleting ? 'Deleting...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingDelete(false)}
                        disabled={deleting}
                        className="text-xs text-[#57534E] hover:text-[#1C1917] underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {actionError && (
                <p role="alert" className="mt-4 text-sm text-[#991B1B]">
                  {actionError}
                </p>
              )}

              <textarea
                ref={textareaRef}
                aria-label="Idea text"
                value={draftBody}
                onChange={(e) => handleBodyChange(e.target.value)}
                onBlur={handleEditorBlur}
                placeholder="Write your idea..."
                className="mt-6 w-full flex-1 min-h-[60vh] resize-none bg-transparent font-[Georgia,serif] text-lg leading-relaxed text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none"
              />
            </div>
          )}
        </section>
      </div>
    </main>
  )
}
