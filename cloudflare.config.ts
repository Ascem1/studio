import { bindings, defineConfig, defineWorker } from '@cloudflare/config'

export default defineConfig({
  worker: defineWorker({
    name: 'studio',
    entrypoint: 'worker/index.ts',
    compatibilityDate: '2026-12-18',
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    env: {
      GEMINI_API_KEY: bindings.secret(),
      GEMINI_MODEL: bindings.secret(),
      LLM_API_KEY: bindings.secret(),
      LLM_BASE_URL: bindings.secret(),
      LLM_MODEL: bindings.secret(),
      SUPABASE_URL: bindings.secret(),
      SUPABASE_PUBLISHABLE_KEY: bindings.secret(),
      UNSPLASH_ACCESS_KEY: bindings.secret(),
    },
  }),
})
