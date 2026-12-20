import { useState } from 'react'
import { supabase } from '../lib/supabase'

const linkText = 'cursor-pointer text-sm text-[#4A5560] underline underline-offset-4 hover:text-[#1E2A32]'
const fieldClass =
  'w-full border border-[#E2DACA] bg-[#F5F1E8] px-3 py-2 text-[#1E2A32] focus:border-[#1F4E5F] focus:outline-none'
const buttonClass =
  'cursor-pointer border border-[#1F4E5F] bg-[#1F4E5F] px-4 py-2 text-sm text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'

export function VoiceSettings() {
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [samples, setSamples] = useState('')
  const [banned, setBanned] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function load() {
    const { data, error } = await supabase
      .from('settings')
      .select('voice_samples,banned_phrases')
      .maybeSingle()
    if (error) {
      setMessage(`Could not load your voice settings (${error.message})`)
      return
    }
    setSamples(typeof data?.voice_samples === 'string' ? data.voice_samples : '')
    setBanned(typeof data?.banned_phrases === 'string' ? data.banned_phrases : '')
    setLoaded(true)
  }

  function toggle() {
    const next = !open
    setOpen(next)
    if (next && !loaded) void load()
  }

  async function save() {
    setBusy(true)
    setMessage(null)
    const {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session) {
      setMessage('Not signed in.')
      setBusy(false)
      return
    }
    const { error } = await supabase.from('settings').upsert(
      {
        user_id: session.user.id,
        voice_samples: samples,
        banned_phrases: banned,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    )
    setMessage(error ? `Not saved (${error.message})` : 'Saved. Applies to your next Polish, article and posts.')
    setBusy(false)
  }

  return (
    <div className="mt-2 w-full">
      <button type="button" className={linkText} onClick={toggle}>
        {open ? 'Hide your voice' : 'Your voice'}
      </button>
      {open ? (
        <div className="mt-3 max-w-3xl space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm text-[#4A5560]" htmlFor="voice-samples">
              Writing samples: 5 to 10 paragraphs you are proud of, separated by blank lines
            </label>
            <textarea
              id="voice-samples"
              className={`${fieldClass} min-h-[14rem] resize-y font-[Georgia,serif] text-base leading-7`}
              value={samples}
              maxLength={8000}
              onChange={(event) => setSamples(event.target.value)}
            />
            <p className="text-xs text-[#6B7680]">{samples.length} of 8000 characters</p>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm text-[#4A5560]" htmlFor="voice-banned">
              Words and phrases the AI must never use, one per line
            </label>
            <textarea
              id="voice-banned"
              className={`${fieldClass} min-h-[6rem] resize-y text-base`}
              value={banned}
              maxLength={1000}
              onChange={(event) => setBanned(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving...' : 'Save'}
            </button>
            {message ? <span className="text-sm text-[#6B7680]">{message}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
