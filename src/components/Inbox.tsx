import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { InstagramSection } from './InstagramSection'
import { ArticleSection } from './ArticleSection'
import { PostsSection } from './PostsSection'
import { ExportBackup } from './ExportBackup'
import { VoiceSettings } from './VoiceSettings'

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
type OutputPlatform = 'facebook' | 'notes'

interface OutputRow {
  id: string
  user_id: string
  idea_id: string
  platform: OutputPlatform
  body: string
  created_at: string
  updated_at: string
}

interface InboxProps {
  userId: string
  onSignOut: () => Promise<void> | void
}

const AUTOSAVE_DELAY_MS = 800
const RETRY_DELAY_MS = 2500
const EDIT_TIMEOUT_MS = 110000
const GENERATE_TIMEOUT_MS = 110000
const COPIED_FEEDBACK_MS = 2000

const OUTPUT_PLATFORMS: Array<{
  platform: OutputPlatform
  title: string
}> = [
  { platform: 'facebook', title: 'Facebook post' },
  { platform: 'notes', title: 'Substack Note' },
]

function emptyOutputRecord<T>(value: T): Record<OutputPlatform, T> {
  return { facebook: value, notes: value }
}

function getOutputKey(ideaId: string, platform: OutputPlatform): string {
  return `${ideaId}:${platform}`
}

function getSaveStatusLabel(state: SaveState): string {
  if (state === 'saving') return 'Saving...'
  if (state === 'saved') return 'Saved'
  if (state === 'error') return 'Not saved, retrying'
  return ''
}

async function formatEditApiError(response: Response): Promise<string> {
  let errBody: { error?: unknown; reason?: unknown } | null = null
  try {
    errBody = (await response.json()) as {
      error?: unknown
      reason?: unknown
    }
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
  const [editingMode, setEditingMode] = useState<'faithful' | 'polish' | null>(null)
  const editing = editingMode !== null
  const [editError, setEditError] = useState<string | null>(null)
  const [editResult, setEditResult] = useState<{
    original: string
    edited: string
    reading?: string
  } | null>(null)
  const [undoText, setUndoText] = useState<string | null>(null)
  const [pushedText, setPushedText] = useState<{ id: number; text: string } | null>(null)
  const [creating, setCreating] = useState(false)
  const [mutatingStatus, setMutatingStatus] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const [outputsBody, setOutputsBody] = useState<Record<OutputPlatform, string>>(
    () => emptyOutputRecord(''),
  )
  const [outputExists, setOutputExists] = useState<
    Record<OutputPlatform, boolean>
  >(() => emptyOutputRecord(false))
  const [outputSaveState, setOutputSaveState] = useState<
    Record<OutputPlatform, SaveState>
  >(() => emptyOutputRecord<SaveState>('idle'))
  const [generatingOutput, setGeneratingOutput] = useState<
    Record<OutputPlatform, boolean>
  >(() => emptyOutputRecord(false))
  const [outputError, setOutputError] = useState<
    Record<OutputPlatform, string | null>
  >(() => emptyOutputRecord<string | null>(null))
  const [confirmingRegenerate, setConfirmingRegenerate] = useState<
    Record<OutputPlatform, boolean>
  >(() => emptyOutputRecord(false))
  const [copiedPlatform, setCopiedPlatform] = useState<
    Record<OutputPlatform, boolean>
  >(() => emptyOutputRecord(false))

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

  const outputAutosaveTimersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map())
  const outputRetryTimersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map())
  const copyTimersRef = useRef<
    Map<OutputPlatform, ReturnType<typeof setTimeout>>
  >(new Map())
  const pendingOutputDraftsRef = useRef<Map<string, string>>(new Map())
  const lastSavedOutputBodyRef = useRef<Map<string, string>>(new Map())
  const saveOutputBodyRef = useRef<
    | ((
        ideaId: string,
        platform: OutputPlatform,
        bodyToSave: string,
      ) => Promise<boolean>)
    | null
  >(null)

  useEffect(() => {
    selectedIdRef.current = selectedId
  }, [selectedId])

  useEffect(() => {
    isMountedRef.current = true
    const outputAutosaveTimers = outputAutosaveTimersRef.current
    const outputRetryTimers = outputRetryTimersRef.current
    const copyTimers = copyTimersRef.current
    return () => {
      isMountedRef.current = false
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current)
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
      for (const timer of outputAutosaveTimers.values()) clearTimeout(timer)
      for (const timer of outputRetryTimers.values()) clearTimeout(timer)
      for (const timer of copyTimers.values()) clearTimeout(timer)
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

  const resetOutputsState = useCallback(() => {
    setOutputsBody(emptyOutputRecord(''))
    setOutputExists(emptyOutputRecord(false))
    setOutputSaveState(emptyOutputRecord<SaveState>('idle'))
    setOutputError(emptyOutputRecord<string | null>(null))
    setConfirmingRegenerate(emptyOutputRecord(false))
    setCopiedPlatform(emptyOutputRecord(false))
  }, [])

  const clearOutputTimersForIdea = useCallback((ideaId: string) => {
    for (const { platform } of OUTPUT_PLATFORMS) {
      const key = getOutputKey(ideaId, platform)
      const autosaveTimer = outputAutosaveTimersRef.current.get(key)
      if (autosaveTimer) {
        clearTimeout(autosaveTimer)
        outputAutosaveTimersRef.current.delete(key)
      }
      const retryTimer = outputRetryTimersRef.current.get(key)
      if (retryTimer) {
        clearTimeout(retryTimer)
        outputRetryTimersRef.current.delete(key)
      }
      pendingOutputDraftsRef.current.delete(key)
      lastSavedOutputBodyRef.current.delete(key)
    }
  }, [])

  const saveOutputBody = useCallback(
    async (ideaId: string, platform: OutputPlatform, bodyToSave: string) => {
      const key = getOutputKey(ideaId, platform)
      const existingRetry = outputRetryTimersRef.current.get(key)
      if (existingRetry) {
        clearTimeout(existingRetry)
        outputRetryTimersRef.current.delete(key)
      }

      if (isMountedRef.current && selectedIdRef.current === ideaId) {
        setOutputSaveState((prev) => ({ ...prev, [platform]: 'saving' }))
      }

      const nowIso = new Date().toISOString()
      const { error } = await supabase.from('outputs').upsert(
        {
          user_id: userId,
          idea_id: ideaId,
          platform,
          body: bodyToSave,
          updated_at: nowIso,
        },
        { onConflict: 'idea_id,platform' },
      )

      if (!isMountedRef.current) return false

      if (error) {
        if (selectedIdRef.current === ideaId) {
          setOutputSaveState((prev) => ({ ...prev, [platform]: 'error' }))
        }
        const retryTimer = setTimeout(() => {
          outputRetryTimersRef.current.delete(key)
          const latestPending = pendingOutputDraftsRef.current.get(key)
          if (latestPending !== undefined) {
            void saveOutputBodyRef.current?.(ideaId, platform, latestPending)
          }
        }, RETRY_DELAY_MS)
        outputRetryTimersRef.current.set(key, retryTimer)
        return false
      }

      lastSavedOutputBodyRef.current.set(key, bodyToSave)
      if (selectedIdRef.current === ideaId) {
        setOutputExists((prev) => ({ ...prev, [platform]: true }))
      }

      const currentPending = pendingOutputDraftsRef.current.get(key)
      if (currentPending === bodyToSave) {
        pendingOutputDraftsRef.current.delete(key)
        if (selectedIdRef.current === ideaId) {
          setOutputSaveState((prev) => ({ ...prev, [platform]: 'saved' }))
        }
      }

      return true
    },
    [userId],
  )

  useEffect(() => {
    saveOutputBodyRef.current = saveOutputBody
  }, [saveOutputBody])

  const flushIdea = useCallback(
    async (ideaId: string | null): Promise<boolean> => {
      if (!ideaId) return true
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current)
        autosaveTimerRef.current = null
      }
      const pending = pendingDraftsRef.current.get(ideaId)
      if (pending === undefined) return true
      if (lastSavedBodyRef.current.get(ideaId) === pending) {
        pendingDraftsRef.current.delete(ideaId)
        return true
      }
      return await saveIdeaBody(ideaId, pending)
    },
    [saveIdeaBody],
  )

  const flushOutputsForIdea = useCallback(
    async (ideaId: string | null) => {
      if (!ideaId) return
      for (const { platform } of OUTPUT_PLATFORMS) {
        const key = getOutputKey(ideaId, platform)
        const autosaveTimer = outputAutosaveTimersRef.current.get(key)
        if (autosaveTimer) {
          clearTimeout(autosaveTimer)
          outputAutosaveTimersRef.current.delete(key)
        }
        const pending = pendingOutputDraftsRef.current.get(key)
        if (pending === undefined) continue
        if (lastSavedOutputBodyRef.current.get(key) === pending) {
          pendingOutputDraftsRef.current.delete(key)
          continue
        }
        await saveOutputBody(ideaId, platform, pending)
      }
    },
    [saveOutputBody],
  )

  const loadOutputsForIdea = useCallback(async (ideaId: string) => {
    const { data, error } = await supabase
      .from('outputs')
      .select('id, user_id, idea_id, platform, body, created_at, updated_at')
      .eq('idea_id', ideaId)

    if (!isMountedRef.current || selectedIdRef.current !== ideaId) return

    if (error) {
      setOutputError({
        facebook: `Could not load saved posts (${error.message})`,
        notes: `Could not load saved posts (${error.message})`,
      })
      return
    }

    const nextBody = emptyOutputRecord('')
    const nextExists = emptyOutputRecord(false)
    const nextSaveState = emptyOutputRecord<SaveState>('idle')

    for (const row of (data ?? []) as OutputRow[]) {
      if (row.platform !== 'facebook' && row.platform !== 'notes') continue
      const key = getOutputKey(ideaId, row.platform)
      lastSavedOutputBodyRef.current.set(key, row.body)
      nextBody[row.platform] = row.body
      nextExists[row.platform] = true
    }

    for (const { platform } of OUTPUT_PLATFORMS) {
      const key = getOutputKey(ideaId, platform)
      const pending = pendingOutputDraftsRef.current.get(key)
      if (pending !== undefined) {
        nextBody[platform] = pending
        nextSaveState[platform] = 'error'
      }
    }

    setOutputsBody(nextBody)
    setOutputExists(nextExists)
    setOutputSaveState(nextSaveState)
  }, [])

  const openIdea = useCallback(
    async (idea: Idea) => {
      if (selectedIdRef.current === idea.id) return

      const previousId = selectedIdRef.current
      if (previousId) {
        void flushIdea(previousId)
        void flushOutputsForIdea(previousId)
      }

      setActionError(null)
      setEditError(null)
      setEditResult(null)
      setUndoText(null)
      setConfirmingDelete(false)
      resetOutputsState()
      setSelectedId(idea.id)

      const unsaved = pendingDraftsRef.current.get(idea.id)
      const initialBody = unsaved !== undefined ? unsaved : idea.body
      setDraftBody(initialBody)
      setSaveState(unsaved !== undefined ? 'error' : 'idle')

      void loadOutputsForIdea(idea.id)
    },
    [flushIdea, flushOutputsForIdea, loadOutputsForIdea, resetOutputsState],
  )

  const handleBackToList = useCallback(() => {
    const currentId = selectedIdRef.current
    if (currentId) {
      void flushIdea(currentId)
      void flushOutputsForIdea(currentId)
    }
    setConfirmingDelete(false)
    setEditError(null)
    setEditResult(null)
    setUndoText(null)
    resetOutputsState()
    setSelectedId(null)
    setSaveState('idle')
  }, [flushIdea, flushOutputsForIdea, resetOutputsState])

  const handleTabChange = useCallback(
    (tab: IdeaStatus) => {
      if (tab === activeTab) return
      const currentId = selectedIdRef.current
      if (currentId) {
        void flushIdea(currentId)
        void flushOutputsForIdea(currentId)
      }
      setActiveTab(tab)
      setSelectedId(null)
      setConfirmingDelete(false)
      setActionError(null)
      setEditError(null)
      setEditResult(null)
      setUndoText(null)
      resetOutputsState()
      setSaveState('idle')
    },
    [activeTab, flushIdea, flushOutputsForIdea, resetOutputsState],
  )

  const handleNewIdea = useCallback(async () => {
    if (creating) return
    setCreating(true)
    setActionError(null)

    const previousId = selectedIdRef.current
    if (previousId) {
      void flushIdea(previousId)
      void flushOutputsForIdea(previousId)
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
    setEditError(null)
    setEditResult(null)
    setUndoText(null)
    resetOutputsState()
    setSelectedId(created.id)
    setDraftBody('')
    setSaveState('idle')

    requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }, [creating, flushIdea, flushOutputsForIdea, resetOutputsState, userId])

  const applyBodyChange = useCallback(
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

  const handleBodyChange = useCallback(
    (nextBody: string) => {
      setUndoText(null)
      applyBodyChange(nextBody)
    },
    [applyBodyChange],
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
      setEditError(null)
      setEditResult(null)
      setUndoText(null)
      resetOutputsState()
      setSaveState('idle')
    },
    [clearTimers, draftBody, mutatingStatus, resetOutputsState],
  )

  const handleDeletePermanently = useCallback(async () => {
    const ideaId = selectedIdRef.current
    if (!ideaId || deleting) return

    setDeleting(true)
    setActionError(null)
    clearTimers()
    clearOutputTimersForIdea(ideaId)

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
    setEditError(null)
    setEditResult(null)
    setUndoText(null)
    resetOutputsState()
    setSelectedId(null)
    setSaveState('idle')
  }, [clearOutputTimersForIdea, clearTimers, deleting, resetOutputsState])

  const handleSignOutClick = useCallback(async () => {
    const currentId = selectedIdRef.current
    if (currentId) {
      await flushIdea(currentId)
      await flushOutputsForIdea(currentId)
    }
    await onSignOut()
  }, [flushIdea, flushOutputsForIdea, onSignOut])

  const handleEdit = useCallback(
    async (mode: 'faithful' | 'polish') => {
      const ideaId = selectedIdRef.current
      if (!ideaId || editing) return

      const originalText = draftBody
      if (originalText.trim().length === 0) return

      setEditingMode(mode)
      setEditError(null)
      setEditResult(null)

      const controller = new AbortController()
      let timeoutId: ReturnType<typeof setTimeout> | null = null

      try {
        await flushIdea(ideaId)
        if (!isMountedRef.current || selectedIdRef.current !== ideaId) return

        const {
          data: { session },
        } = await supabase.auth.getSession()

        const accessToken = session?.access_token
        if (!accessToken) {
          if (isMountedRef.current && selectedIdRef.current === ideaId) {
            setEditError('AI failed, your text is safe (401: error=unauthorized, reason=missing_session)')
          }
          return
        }

        timeoutId = setTimeout(() => controller.abort(), EDIT_TIMEOUT_MS)

        const response = await fetch('/api/edit', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ text: originalText, mode }),
          signal: controller.signal,
        })

        if (!isMountedRef.current || selectedIdRef.current !== ideaId) return

        if (!response.ok) {
          setEditError(await formatEditApiError(response))
          return
        }

        const data = (await response.json()) as {
          edited?: unknown
          reading?: unknown
        }
        if (
          typeof data.edited !== 'string' ||
          (mode === 'polish' && typeof data.reading !== 'string')
        ) {
          setEditError(
            `AI failed, your text is safe (${response.status}: error=invalid_response, reason=schema_rejected)`,
          )
          return
        }

        setEditResult({
          original: originalText,
          edited: data.edited,
          reading: typeof data.reading === 'string' ? data.reading : undefined,
        })
      } catch (err) {
        if (isMountedRef.current && selectedIdRef.current === ideaId) {
          const isTimeout =
            controller.signal.aborted ||
            (err instanceof Error && err.name === 'AbortError')
          setEditError(
            isTimeout
              ? 'AI failed, your text is safe (timeout)'
              : 'AI failed, your text is safe (network error)',
          )
        }
      } finally {
        if (timeoutId !== null) {
          clearTimeout(timeoutId)
        }
        if (isMountedRef.current) {
          setEditingMode(null)
        }
      }
    },
    [draftBody, editing, flushIdea],
  )

  const handleUseEdit = useCallback(() => {
    if (!editResult) return
    const previousBody = draftBody
    applyBodyChange(editResult.edited)
    setPushedText({ id: Date.now(), text: editResult.edited })
    setUndoText(previousBody)
    setEditResult(null)
    setEditError(null)
  }, [applyBodyChange, draftBody, editResult])

  const handleDiscardEdit = useCallback(() => {
    setEditResult(null)
  }, [])

  const handleUndo = useCallback(() => {
    if (undoText === null) return
    applyBodyChange(undoText)
    setPushedText({ id: Date.now(), text: undoText })
    setUndoText(null)
  }, [applyBodyChange, undoText])

  const handleOutputChange = useCallback(
    (platform: OutputPlatform, nextBody: string) => {
      const ideaId = selectedIdRef.current
      if (!ideaId) return

      const key = getOutputKey(ideaId, platform)
      setOutputsBody((prev) => ({ ...prev, [platform]: nextBody }))
      pendingOutputDraftsRef.current.set(key, nextBody)
      setOutputSaveState((prev) => ({ ...prev, [platform]: 'saving' }))

      const existingTimer = outputAutosaveTimersRef.current.get(key)
      if (existingTimer) {
        clearTimeout(existingTimer)
      }
      const timer = setTimeout(() => {
        outputAutosaveTimersRef.current.delete(key)
        const latest = pendingOutputDraftsRef.current.get(key)
        if (latest !== undefined) {
          void saveOutputBody(ideaId, platform, latest)
        }
      }, AUTOSAVE_DELAY_MS)
      outputAutosaveTimersRef.current.set(key, timer)
    },
    [saveOutputBody],
  )

  const handleOutputBlur = useCallback(
    (platform: OutputPlatform) => {
      const ideaId = selectedIdRef.current
      if (!ideaId) return
      const key = getOutputKey(ideaId, platform)
      const existingTimer = outputAutosaveTimersRef.current.get(key)
      if (existingTimer) {
        clearTimeout(existingTimer)
        outputAutosaveTimersRef.current.delete(key)
      }
      const pending = pendingOutputDraftsRef.current.get(key)
      if (pending === undefined) return
      if (lastSavedOutputBodyRef.current.get(key) === pending) {
        pendingOutputDraftsRef.current.delete(key)
        return
      }
      void saveOutputBody(ideaId, platform, pending)
    },
    [saveOutputBody],
  )

  const runGenerateOutput = useCallback(
    async (platform: OutputPlatform) => {
      const ideaId = selectedIdRef.current
      if (!ideaId || generatingOutput[platform]) return

      const sourceText = draftBody
      if (sourceText.trim().length === 0) return

      setConfirmingRegenerate((prev) => ({ ...prev, [platform]: false }))
      setGeneratingOutput((prev) => ({ ...prev, [platform]: true }))
      setOutputError((prev) => ({ ...prev, [platform]: null }))

      const controller = new AbortController()
      let timeoutId: ReturnType<typeof setTimeout> | null = null

      try {
        const ideaSaved = await flushIdea(ideaId)
        if (!isMountedRef.current || selectedIdRef.current !== ideaId) return
        if (!ideaSaved) {
          setOutputError((prev) => ({
            ...prev,
            [platform]: 'Could not save your idea before generating.',
          }))
          return
        }

        const {
          data: { session },
        } = await supabase.auth.getSession()

        const accessToken = session?.access_token
        if (!accessToken) {
          if (isMountedRef.current && selectedIdRef.current === ideaId) {
            setOutputError((prev) => ({
              ...prev,
              [platform]:
                'AI failed, your text is safe (401: error=unauthorized, reason=missing_session)',
            }))
          }
          return
        }

        timeoutId = setTimeout(() => controller.abort(), GENERATE_TIMEOUT_MS)

        const response = await fetch('/api/edit', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ text: sourceText, mode: platform }),
          signal: controller.signal,
        })

        if (!isMountedRef.current || selectedIdRef.current !== ideaId) return

        if (!response.ok) {
          const message = await formatEditApiError(response)
          setOutputError((prev) => ({ ...prev, [platform]: message }))
          return
        }

        const data = (await response.json()) as { edited?: unknown }
        if (typeof data.edited !== 'string' || data.edited.length === 0) {
          setOutputError((prev) => ({
            ...prev,
            [platform]: `AI failed, your text is safe (${response.status}: error=invalid_response, reason=schema_rejected)`,
          }))
          return
        }

        const generatedText = data.edited
        const nowIso = new Date().toISOString()
        const { error: upsertError } = await supabase.from('outputs').upsert(
          {
            user_id: userId,
            idea_id: ideaId,
            platform,
            body: generatedText,
            updated_at: nowIso,
          },
          { onConflict: 'idea_id,platform' },
        )

        if (!isMountedRef.current || selectedIdRef.current !== ideaId) return

        if (upsertError) {
          setOutputError((prev) => ({
            ...prev,
            [platform]: `AI failed, your text is safe (${upsertError.message})`,
          }))
          return
        }

        const key = getOutputKey(ideaId, platform)
        const autosaveTimer = outputAutosaveTimersRef.current.get(key)
        if (autosaveTimer) {
          clearTimeout(autosaveTimer)
          outputAutosaveTimersRef.current.delete(key)
        }
        const retryTimer = outputRetryTimersRef.current.get(key)
        if (retryTimer) {
          clearTimeout(retryTimer)
          outputRetryTimersRef.current.delete(key)
        }
        pendingOutputDraftsRef.current.delete(key)
        lastSavedOutputBodyRef.current.set(key, generatedText)

        setOutputsBody((prev) => ({ ...prev, [platform]: generatedText }))
        setOutputExists((prev) => ({ ...prev, [platform]: true }))
        setOutputSaveState((prev) => ({ ...prev, [platform]: 'saved' }))
      } catch (err) {
        if (isMountedRef.current && selectedIdRef.current === ideaId) {
          const isTimeout =
            controller.signal.aborted ||
            (err instanceof Error && err.name === 'AbortError')
          setOutputError((prev) => ({
            ...prev,
            [platform]: isTimeout
              ? 'AI failed, your text is safe (timeout)'
              : 'AI failed, your text is safe (network error)',
          }))
        }
      } finally {
        if (timeoutId !== null) {
          clearTimeout(timeoutId)
        }
        if (isMountedRef.current) {
          setGeneratingOutput((prev) => ({ ...prev, [platform]: false }))
        }
      }
    },
    [draftBody, flushIdea, generatingOutput, userId],
  )

  const handleCopyOutput = useCallback(
    async (platform: OutputPlatform) => {
      const text = outputsBody[platform]
      if (text.length === 0) return

      try {
        await navigator.clipboard.writeText(text)
        if (!isMountedRef.current) return
        setCopiedPlatform((prev) => ({ ...prev, [platform]: true }))
        const existing = copyTimersRef.current.get(platform)
        if (existing) clearTimeout(existing)
        const timer = setTimeout(() => {
          copyTimersRef.current.delete(platform)
          if (isMountedRef.current) {
            setCopiedPlatform((prev) => ({ ...prev, [platform]: false }))
          }
        }, COPIED_FEEDBACK_MS)
        copyTimersRef.current.set(platform, timer)
      } catch {
        if (isMountedRef.current) {
          setOutputError((prev) => ({
            ...prev,
            [platform]: 'Could not copy to clipboard.',
          }))
        }
      }
    },
    [outputsBody],
  )

  const visibleIdeas = useMemo(
    () => ideas.filter((item) => item.status === activeTab),
    [ideas, activeTab],
  )

  const selectedIdea = useMemo(
    () => ideas.find((item) => item.id === selectedId) ?? null,
    [ideas, selectedId],
  )

  const saveStatusLabel = getSaveStatusLabel(saveState)

  const [ideaTab, setIdeaTab] = useState<'write' | 'posts' | 'instagram' | 'article'>('write')
  const [tabIdeaId, setTabIdeaId] = useState<string | null>(null)
  if (selectedIdea && selectedIdea.id !== tabIdeaId) {
    setTabIdeaId(selectedIdea.id)
    setIdeaTab('write')
  }

  return (
    <main className="min-h-dvh bg-[#0F171C] text-[#E9E4D8] flex flex-col pb-40 md:pb-0">
      <header className="border-b border-[#2A3841] px-6 py-5 md:px-10">
        <div className="mx-auto flex max-w-6xl items-baseline justify-between">
          <h1 className="font-[Georgia,serif] text-2xl font-normal tracking-tight">
            {activeTab === 'inbox' ? 'Inbox' : 'Archived'}
          </h1>
          
        </div>
      <details className="mx-auto mt-3 max-w-6xl"><summary className="cursor-pointer text-sm text-[#A9B4BB]">More</summary><div className="mt-3 space-y-3"><ExportBackup /><VoiceSettings /><button type="button" onClick={handleSignOutClick} className="cursor-pointer text-sm text-[#A9B4BB] underline underline-offset-4 hover:text-[#E9E4D8]">Sign out</button></div></details></header>

      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col md:flex-row">
        {/* Left column: list */}
        <aside
          className={`w-full border-[#2A3841] px-6 py-8 md:w-80 md:shrink-0 md:border-r md:px-8 ${
            selectedIdea ? 'hidden md:block' : 'block'
          }`}
        >
          <button
            type="button"
            onClick={handleNewIdea}
            disabled={creating}
            className="hidden md:block w-full bg-[#2F7A8F] px-4 py-2.5 text-sm tracking-wide text-white hover:bg-[#3C8DA3] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {creating ? 'Creating...' : 'New idea'}
          </button>

          <nav
            aria-label="Idea status"
            className="mt-7 flex gap-6 border-b border-[#2A3841] pb-3 text-sm"
          >
            <button
              type="button"
              onClick={() => handleTabChange('inbox')}
              className={`cursor-pointer pb-1 transition-colors ${
                activeTab === 'inbox'
                  ? 'border-b border-[#2F7A8F] text-[#E9E4D8]'
                  : 'text-[#8795A0] hover:text-[#E9E4D8]'
              }`}
            >
              Inbox
            </button>
            <button
              type="button"
              onClick={() => handleTabChange('archived')}
              className={`cursor-pointer pb-1 transition-colors ${
                activeTab === 'archived'
                  ? 'border-b border-[#2F7A8F] text-[#E9E4D8]'
                  : 'text-[#8795A0] hover:text-[#E9E4D8]'
              }`}
            >
              Archived
            </button>
          </nav>

          {loadError && (
            <p role="alert" className="mt-6 text-sm text-[#F28B82]">
              {loadError}
            </p>
          )}

          {loading ? (
            <p className="mt-8 text-sm text-[#8795A0]">Loading...</p>
          ) : visibleIdeas.length === 0 ? (
            <p className="mt-8 text-sm leading-relaxed text-[#8795A0]">
              {activeTab === 'inbox'
                ? 'No ideas in your inbox yet.'
                : 'No archived ideas.'}
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-[#2A3841]">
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
                          : 'hover:bg-[#16222A] -mx-3 px-3'
                      }`}
                    >
                      <div className="font-[Georgia,serif] text-base leading-snug text-[#E9E4D8] truncate">
                        {getIdeaTitle(idea.body)}
                      </div>
                      <div className="mt-1 text-xs text-[#8795A0]">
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
              <p className="font-[Georgia,serif] text-lg text-[#8795A0]">
                Select an idea or start a new one.
              </p>
            </div>
          ) : (
            <div className="flex flex-1 flex-col">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#2A3841] pb-4">
                <div className="flex items-center gap-5">
                  <button
                    type="button"
                    onClick={handleBackToList}
                    className="text-sm text-[#A9B4BB] hover:text-[#E9E4D8] underline underline-offset-4 cursor-pointer md:hidden"
                  >
                    Back
                  </button>
                  <span
                    aria-live="polite"
                    className={`text-xs ${
                      saveState === 'error'
                        ? 'text-[#F28B82]'
                        : 'text-[#8795A0]'
                    }`}
                  >
                    {saveStatusLabel}
                  </span>
                </div>

                </div>

              <div className="sticky top-0 z-10 -mx-6 mb-6 flex border-b border-[#2A3841] bg-[#0F171C] px-6 md:-mx-14 md:px-14">
                {(['write', 'posts', 'instagram', 'article'] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setIdeaTab(key)}
                    className={`-mb-px flex-1 cursor-pointer border-b-2 px-2 py-3 text-base md:flex-none md:px-6 ${
                      ideaTab === key
                        ? 'border-[#D4A24A] text-[#E9E4D8]'
                        : 'border-transparent text-[#8795A0] hover:text-[#E9E4D8]'
                    }`}
                  >
                    {{ write: 'Write', posts: 'Posts', instagram: 'Instagram', article: 'Article' }[key]}
                  </button>
                ))}
              </div>

              <div className={ideaTab === 'write' ? '' : 'hidden'}>
                <div className="fixed inset-x-0 bottom-0 z-20 flex flex-wrap items-center justify-center gap-3 border-t border-[#2A3841] bg-[#0F171C] px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] text-sm md:static md:z-auto md:justify-start md:border-0 md:bg-transparent md:p-0">
                  <button
                    type="button"
                    onClick={() => handleEdit('faithful')}
                    disabled={
                      editing ||
                      mutatingStatus ||
                      deleting ||
                      draftBody.trim().length === 0
                    }
                    className="cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-[#E9E4D8] hover:border-[#2F7A8F] disabled:opacity-50"
                  >
                    {editingMode === 'faithful' ? 'Editing...' : 'Faithful edit'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleEdit('polish')}
                    disabled={
                      editing ||
                      mutatingStatus ||
                      deleting ||
                      draftBody.trim().length === 0
                    }
                    className="cursor-pointer border border-[#2F7A8F] bg-[#2F7A8F] px-4 py-2 text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {editingMode === 'polish' ? 'Editing...' : 'Polish'}
                  </button>

                  {undoText !== null && (
                    <button
                      type="button"
                      onClick={handleUndo}
                      disabled={editing || mutatingStatus || deleting}
                      className="cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-[#E9E4D8] hover:border-[#2F7A8F] disabled:opacity-50"
                    >
                      Undo
                    </button>
                  )}

                  {selectedIdea.status === 'inbox' ? (
                    <button
                      type="button"
                      onClick={() => handleUpdateStatus('archived')}
                      disabled={mutatingStatus || deleting}
                      className="cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-[#E9E4D8] hover:border-[#2F7A8F] disabled:opacity-50"
                    >
                      Archive
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleUpdateStatus('inbox')}
                      disabled={mutatingStatus || deleting}
                      className="cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-[#E9E4D8] hover:border-[#2F7A8F] disabled:opacity-50"
                    >
                      Restore
                    </button>
                  )}

                  {!confirmingDelete ? (
                    <button
                      type="button"
                      onClick={() => setConfirmingDelete(true)}
                      disabled={mutatingStatus || deleting}
                      className="text-[#8795A0] hover:text-[#F28B82] underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                    >
                      Delete permanently
                    </button>
                  ) : (
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-[#A9B4BB]">
                        Delete permanently?
                      </span>
                      <button
                        type="button"
                        onClick={handleDeletePermanently}
                        disabled={deleting}
                        className="text-xs text-[#F28B82] hover:underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                      >
                        {deleting ? 'Deleting...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingDelete(false)}
                        disabled={deleting}
                        className="text-xs cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-[#E9E4D8] hover:border-[#2F7A8F] disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>

              {actionError && (
                <p role="alert" className="mt-4 text-sm text-[#F28B82]">
                  {actionError}
                </p>
              )}

              {editing && (
                <p aria-live="polite" className="mt-4 text-xs text-[#8795A0]">
                  Retrying automatically if the AI is busy...
                </p>
              )}

              {editError && (
                <p role="alert" className="mt-4 text-sm text-[#F28B82]">
                  {editError}
                </p>
              )}

              <textarea
                ref={textareaRef}
                aria-label="Idea text"
                value={draftBody}
                onChange={(e) => handleBodyChange(e.target.value)}
                onBlur={handleEditorBlur}
                placeholder="Write your idea..."
                className="mt-6 w-full flex-1 min-h-[60vh] resize-none bg-transparent p-4 border border-[#2A3841] focus:border-[#D4A24A] font-[Georgia,serif] text-lg leading-relaxed text-[#E9E4D8] placeholder:text-[#7F8C95] focus:outline-none"
              />

              {editResult && (
                <div className="mt-8 border border-[#2A3841] bg-[#16222A] p-5">
                  {editResult.reading && (
                    <p className="mb-4 text-sm text-[#A9B4BB]">
                      What I understood: {editResult.reading}
                    </p>
                  )}
                  <div className="grid gap-6 md:grid-cols-2">
                    <div>
                      <div className="text-xs uppercase tracking-wider text-[#8795A0]">
                        Original
                      </div>
                      <p className="mt-2 whitespace-pre-wrap font-[Georgia,serif] text-base leading-relaxed text-[#A9B4BB]">
                        {editResult.original}
                      </p>
                    </div>
                    <div>
                      <div className="text-xs uppercase tracking-wider text-[#8795A0]">
                        Edited
                      </div>
                      <p className="mt-2 whitespace-pre-wrap font-[Georgia,serif] text-base leading-relaxed text-[#E9E4D8]">
                        {editResult.edited}
                      </p>
                    </div>
                  </div>
                  <div className="mt-5 flex items-center gap-4">
                    <button
                      type="button"
                      onClick={handleUseEdit}
                      className="bg-[#2F7A8F] px-4 py-2 text-sm tracking-wide text-white hover:bg-[#3C8DA3] transition-colors cursor-pointer"
                    >
                      Use edit
                    </button>
                    <button
                      type="button"
                      onClick={handleDiscardEdit}
                      className="text-sm text-[#A9B4BB] hover:text-[#E9E4D8] underline underline-offset-4 cursor-pointer"
                    >
                      Discard
                    </button>
                  </div>
                </div>
              )}

              </div>

<div className={ideaTab === 'posts' ? 'mt-6' : 'hidden'}><PostsSection key={selectedIdea.id} ideaId={selectedIdea.id} userId={userId} ideaText={draftBody} /><div className="hidden">
                <h2 className="font-[Georgia,serif] text-lg font-normal text-[#E9E4D8]">
                  Create
                </h2>

                <div className="mt-4 grid gap-6 md:grid-cols-2">
                  {OUTPUT_PLATFORMS.map(({ platform, title }) => {
                    const body = outputsBody[platform]
                    const hasOutput = outputExists[platform] || body.length > 0
                    const isGenerating = generatingOutput[platform]
                    const isConfirming = confirmingRegenerate[platform]
                    const statusLabel = getSaveStatusLabel(
                      outputSaveState[platform],
                    )
                    const errorMsg = outputError[platform]
                    const isCopied = copiedPlatform[platform]

                    return (
                      <div
                        key={platform}
                        className="flex flex-col border border-[#2A3841] bg-[#16222A] p-5"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="flex items-baseline gap-3">
                            <h3 className="font-[Georgia,serif] text-base font-normal text-[#E9E4D8]">
                              {title}
                            </h3>
                            {statusLabel && (
                              <span
                                aria-live="polite"
                                className={`text-xs ${
                                  outputSaveState[platform] === 'error'
                                    ? 'text-[#F28B82]'
                                    : 'text-[#8795A0]'
                                }`}
                              >
                                {statusLabel}
                              </span>
                            )}
                          </div>

                          {!isConfirming ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (hasOutput) {
                                  setConfirmingRegenerate((prev) => ({
                                    ...prev,
                                    [platform]: true,
                                  }))
                                } else {
                                  void runGenerateOutput(platform)
                                }
                              }}
                              disabled={
                                isGenerating ||
                                mutatingStatus ||
                                deleting ||
                                draftBody.trim().length === 0
                              }
                              className="text-sm cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-[#E9E4D8] hover:border-[#2F7A8F] disabled:opacity-50"
                            >
                              {hasOutput ? 'Regenerate' : 'Generate'}
                            </button>
                          ) : (
                            <div className="flex items-center gap-3">
                              <span className="text-xs text-[#A9B4BB]">
                                Overwrite existing?
                              </span>
                              <button
                                type="button"
                                onClick={() => void runGenerateOutput(platform)}
                                disabled={isGenerating}
                                className="text-xs text-[#F28B82] hover:underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmingRegenerate((prev) => ({
                                    ...prev,
                                    [platform]: false,
                                  }))
                                }
                                disabled={isGenerating}
                                className="text-xs cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-[#E9E4D8] hover:border-[#2F7A8F] disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>

                        {isGenerating && (
                          <p className="mt-2 text-xs text-[#8795A0]">
                            Retrying automatically if the AI is busy...
                          </p>
                        )}

                        {errorMsg && (
                          <p
                            role="alert"
                            className="mt-2 text-sm text-[#F28B82]"
                          >
                            {errorMsg}
                          </p>
                        )}

                        <textarea
                          aria-label={title}
                          value={body}
                          onChange={(e) =>
                            handleOutputChange(platform, e.target.value)
                          }
                          onBlur={() => handleOutputBlur(platform)}
                          rows={8}
                          placeholder={`Your ${title} will appear here...`}
                          className="mt-3 w-full flex-1 resize-y bg-transparent font-[Georgia,serif] text-base leading-relaxed text-[#E9E4D8] placeholder:text-[#7F8C95] focus:outline-none"
                        />

                        <div className="mt-3 flex items-center justify-between border-t border-[#2A3841] pt-3 text-xs text-[#8795A0]">
                          <span>{body.length} characters</span>
                          <button
                            type="button"
                            onClick={() => void handleCopyOutput(platform)}
                            disabled={body.length === 0}
                            className="text-sm cursor-pointer border border-[#2A3841] bg-[#0F171C] px-4 py-2 text-[#E9E4D8] hover:border-[#2F7A8F] disabled:opacity-50"
                          >
                            {isCopied ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              </div><div className={ideaTab === 'instagram' ? 'mt-6' : 'hidden'}>
                <h2 className="font-[Georgia,serif] text-lg font-normal text-[#E9E4D8]">
                  Instagram
                </h2>
                <InstagramSection key={selectedIdea.id} ideaId={selectedIdea.id} userId={userId} ideaText={draftBody} pushedText={pushedText} /></div><div className={ideaTab === 'article' ? 'mt-6' : 'hidden'}><h2 className="font-[Georgia,serif] text-lg font-normal text-[#E9E4D8]">Substack article</h2><ArticleSection key={selectedIdea.id} ideaId={selectedIdea.id} userId={userId} ideaText={draftBody} />
              </div>
            </div>
          )}
        </section>
      </div>
    {!selectedIdea ? (
        <button
          type="button"
          onClick={handleNewIdea}
          disabled={creating}
          className="fixed right-5 bottom-[calc(1.5rem+env(safe-area-inset-bottom))] z-20 cursor-pointer rounded-full bg-[#2F7A8F] px-6 py-4 text-base text-white shadow-lg disabled:opacity-50 md:hidden"
        >
          {creating ? 'Creating...' : 'New idea'}
        </button>
      ) : null}
    </main>
  )
}
