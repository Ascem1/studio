import { CORE_PRINCIPLES, FACEBOOK, FAITHFUL_EDIT, NOTES, POLISH } from './editorial'

type EditMode = 'faithful' | 'polish' | 'facebook' | 'notes'

const TASK_PROMPTS: Record<EditMode, string> = {
  faithful: FAITHFUL_EDIT,
  polish: POLISH,
  facebook: FACEBOOK,
  notes: NOTES,
}

export interface Env {
  GEMINI_API_KEY: string
  GEMINI_MODEL: string
  LLM_API_KEY: string
  LLM_BASE_URL: string
  LLM_MODEL: string
  SUPABASE_URL: string
  SUPABASE_PUBLISHABLE_KEY: string
}

const MAX_EDIT_TEXT_LENGTH = 20000
const LLM_TIMEOUT_MS = 25000
const LLM_RETRY_DELAYS_MS = [1500, 3000]
const LLM_RETRYABLE_STATUSES = new Set([500, 502, 503, 504])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

type LLMFetchResult =
  | { ok: true; response: Response }
  | { ok: false; errorResponse: Response }

async function fetchWithRetry(
  endpoint: string,
  apiKey: string,
  payload: string,
): Promise<LLMFetchResult> {
  const maxAttempts = LLM_RETRY_DELAYS_MS.length + 1
  let lastReason = 'llm_network_error'

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await sleep(LLM_RETRY_DELAYS_MS[attempt - 1])
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS)

    try {
      const llmResponse = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: payload,
        signal: controller.signal,
      })

      if (llmResponse.ok) {
        return { ok: true, response: llmResponse }
      }

      const reason = `llm_status_${llmResponse.status}`
      if (LLM_RETRYABLE_STATUSES.has(llmResponse.status)) {
        await llmResponse.body?.cancel().catch(() => {})
        lastReason = reason
        continue
      }

      let detail = ''
      try {
        const rawError = await llmResponse.text()
        try {
          const parsedError = JSON.parse(rawError) as {
            error?: { message?: unknown }
          }
          if (typeof parsedError?.error?.message === 'string') {
            detail = parsedError.error.message.slice(0, 200)
          } else {
            detail = rawError.slice(0, 200)
          }
        } catch {
          detail = rawError.slice(0, 200)
        }
      } catch {
        detail = ''
      }

      if (llmResponse.status === 429) {
        return {
          ok: false,
          errorResponse: json({ error: 'quota', reason, detail }, 429),
        }
      }
      return {
        ok: false,
        errorResponse: json({ error: 'ai_failed', reason, detail }, 502),
      }
    } catch (err) {
      const isTimeout =
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError')
      lastReason = isTimeout ? 'llm_timeout' : 'llm_network_error'
    } finally {
      clearTimeout(timeoutId)
    }
  }

  return {
    ok: false,
    errorResponse: json({ error: 'ai_busy', reason: lastReason }, 503),
  }
}

interface ChatCompletionsResponse {
  choices?: Array<{
    message?: {
      content?: unknown
    }
  }>
}

type CallLLMResult =
  | { ok: true; content: string }
  | { ok: false; errorResponse: Response }

async function callLLM(
  env: Env,
  system: string,
  user: string,
  temperature: number,
): Promise<CallLLMResult> {
  if (!env.LLM_API_KEY || !env.LLM_BASE_URL || !env.LLM_MODEL) {
    return {
      ok: false,
      errorResponse: json({ error: 'ai_failed', reason: 'missing_config' }, 502),
    }
  }

  const baseUrl = env.LLM_BASE_URL.replace(/\/+$/, '')
  const endpoint = `${baseUrl}/chat/completions`
  const payload = JSON.stringify({
    model: env.LLM_MODEL,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature,
  })

  const llmResult = await fetchWithRetry(endpoint, env.LLM_API_KEY, payload)
  if (!llmResult.ok) {
    return llmResult
  }

  let data: ChatCompletionsResponse
  try {
    data = (await llmResult.response.json()) as ChatCompletionsResponse
  } catch {
    return {
      ok: false,
      errorResponse: json({ error: 'ai_failed', reason: 'bad_json' }, 502),
    }
  }

  const content = data.choices?.[0]?.message?.content
  if (typeof content !== 'string' || content.length === 0) {
    return {
      ok: false,
      errorResponse: json({ error: 'ai_failed', reason: 'bad_json' }, 502),
    }
  }

  return { ok: true, content }
}

function parsePolishReply(rawText: string): { edited: string; reading: string } {
  const normalized = rawText.replace(/\r\n/g, '\n').trim()
  const lines = normalized.split('\n')
  const separatorIndex = lines.findIndex((line) => line.trim() === '---')

  if (separatorIndex > 0 && lines[0].startsWith('READING:')) {
    const reading = lines
      .slice(0, separatorIndex)
      .join(' ')
      .slice('READING:'.length)
      .trim()
    const edited = lines
      .slice(separatorIndex + 1)
      .join('\n')
      .trim()
    if (edited.length > 0) {
      return { edited, reading }
    }
  }

  return { edited: rawText.trim(), reading: '' }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function requireAuth(request: Request, env: Env): Promise<Response | null> {
  const authHeader = request.headers.get('Authorization')
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return json({ error: 'unauthorized' }, 401)
  }

  const token = authHeader.slice('Bearer '.length).trim()
  if (!token) {
    return json({ error: 'unauthorized' }, 401)
  }

  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    return json({ error: 'unauthorized' }, 401)
  }

  try {
    const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: env.SUPABASE_PUBLISHABLE_KEY,
      },
    })

    if (!response.ok) {
      return json({ error: 'unauthorized' }, 401)
    }

    return null
  } catch {
    return json({ error: 'unauthorized' }, 401)
  }
}

async function handleHealth(request: Request, env: Env): Promise<Response> {
  const authError = await requireAuth(request, env)
  if (authError) return authError

  return json({ ok: true })
}

async function handleEdit(request: Request, env: Env): Promise<Response> {
  const authError = await requireAuth(request, env)
  if (authError) return authError

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'invalid_request' }, 400)
  }

  if (
    !body ||
    typeof body !== 'object' ||
    !('text' in body) ||
    typeof (body as { text: unknown }).text !== 'string'
  ) {
    return json({ error: 'invalid_request' }, 400)
  }

  const text = (body as { text: string }).text
  if (text.trim().length === 0 || text.length > MAX_EDIT_TEXT_LENGTH) {
    return json({ error: 'invalid_request' }, 400)
  }

  const rawMode = (body as { mode?: unknown }).mode
  if (
    rawMode !== undefined &&
    rawMode !== 'faithful' &&
    rawMode !== 'polish' &&
    rawMode !== 'facebook' &&
    rawMode !== 'notes'
  ) {
    return json({ error: 'invalid_request' }, 400)
  }
  const mode: EditMode = rawMode ?? 'faithful'

  const taskPrompt = TASK_PROMPTS[mode]
  const systemPrompt = `${CORE_PRINCIPLES}\n\n${taskPrompt}`
  const temperature = mode === 'polish' ? 0.7 : 0.3

  const llmResult = await callLLM(env, systemPrompt, text, temperature)
  if (!llmResult.ok) {
    return llmResult.errorResponse
  }

  if (mode === 'polish') {
    return json(parsePolishReply(llmResult.content))
  }

  return json({ edited: llmResult.content })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return handleHealth(request, env)
    }

    if (request.method === 'POST' && url.pathname === '/api/edit') {
      return handleEdit(request, env)
    }

    return json({ error: 'not_found' }, 404)
  },
}
