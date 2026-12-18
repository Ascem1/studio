import { useEffect, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'
import { Inbox } from './components/Inbox'

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
      setLoading(false)
    })

    return () => subscription.unsubscribe()
  }, [])

  async function handleSignIn(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)

    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    })

    if (signInError) {
      setError(signInError.message)
    }

    setSubmitting(false)
  }

  async function handleSignOut() {
    await supabase.auth.signOut()
  }

  if (loading) {
    return <main className="min-h-screen bg-[#FAF7F2] text-[#1C1917]" />
  }

  if (!session) {
    return (
      <main className="min-h-screen bg-[#FAF7F2] text-[#1C1917] flex items-center justify-center px-6 py-16">
        <section className="w-full max-w-sm">
          <h1 className="font-[Georgia,serif] text-3xl font-normal tracking-tight mb-10">
            Sign in
          </h1>

          <form onSubmit={handleSignIn} className="space-y-6">
            <div>
              <label
                htmlFor="email"
                className="block text-sm text-[#44403C] mb-2"
              >
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full border border-[#D6D0C4] bg-white px-3.5 py-2.5 text-sm text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="password"
                className="block text-sm text-[#44403C] mb-2"
              >
                Password
              </label>
              <input
                id="password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full border border-[#D6D0C4] bg-white px-3.5 py-2.5 text-sm text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
              />
            </div>

            {error && (
              <p role="alert" className="text-sm text-[#991B1B]">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-[#1C1917] text-[#FAF7F2] py-2.5 px-4 text-sm tracking-wide hover:bg-[#292524] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>
        </section>
      </main>
    )
  }

  return <Inbox userId={session.user.id} onSignOut={handleSignOut} />
}

export default App
