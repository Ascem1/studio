export interface Env {
  GEMINI_API_KEY: string
  GEMINI_MODEL: string
  SUPABASE_URL: string
  SUPABASE_PUBLISHABLE_KEY: string
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function handleHealth(request: Request, env: Env): Promise<Response> {
  const authHeader = request.headers.get('Authorization')
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return json({ error: 'unauthorized', reason: 'no_auth_header' }, 401)
  }

  const token = authHeader.slice('Bearer '.length).trim()
  if (!token) {
    return json({ error: 'unauthorized', reason: 'no_auth_header' }, 401)
  }

  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    return json({ error: 'unauthorized', reason: 'missing_env' }, 401)
  }

  try {
    const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: env.SUPABASE_PUBLISHABLE_KEY,
      },
    })

    if (!response.ok) {
      return json(
        { error: 'unauthorized', reason: `supabase_rejected_${response.status}` },
        401,
      )
    }

    return json({ ok: true })
  } catch {
    return json({ error: 'unauthorized', reason: 'supabase_fetch_failed' }, 401)
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return handleHealth(request, env)
    }

    return json({ error: 'not_found' }, 404)
  },
}
