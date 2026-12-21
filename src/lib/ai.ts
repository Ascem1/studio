import { supabase } from './supabase'

export type AiResult = { ok: true; edited: string } | { ok: false; message: string }

export async function runAi(
  mode: string,
  text: string,
  timeoutMs = 110000,
): Promise<AiResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession()
    const token = session?.access_token
    if (!token) return { ok: false, message: 'Signed out. Please sign in again.' }

    const response = await fetch('/api/edit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ text, mode }),
      signal: controller.signal,
    })

    if (!response.ok) {
      let err: { error?: unknown; reason?: unknown } | null = null
      try {
        err = (await response.json()) as { error?: unknown; reason?: unknown }
      } catch {
        err = null
      }
      const errField = typeof err?.error === 'string' ? err.error : 'unknown'
      const reasonField = typeof err?.reason === 'string' ? err.reason : 'unknown'
      if (errField === 'ai_busy') {
        return {
          ok: false,
          message: 'The AI is overloaded right now. Your text is safe, try again in a minute.',
        }
      }
      if (response.status === 429) {
        return { ok: false, message: 'Free AI limit reached, try again later.' }
      }
      return {
        ok: false,
        message: `AI failed, your text is safe (${response.status}: ${errField}, ${reasonField})`,
      }
    }

    const data = (await response.json()) as { edited?: unknown }
    if (typeof data.edited !== 'string' || data.edited.trim().length === 0) {
      return { ok: false, message: 'The AI returned nothing. Try again.' }
    }
    return { ok: true, edited: data.edited }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, message: 'That took too long. Your text is safe, try again.' }
    }
    return { ok: false, message: 'Network error. Your text is safe, try again.' }
  } finally {
    clearTimeout(timer)
  }
}
