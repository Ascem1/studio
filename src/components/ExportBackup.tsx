import { useState } from 'react'
import { supabase } from '../lib/supabase'

type Row = Record<string, unknown>

const PAGE_SIZE = 500
const linkButton =
  'cursor-pointer text-sm text-[#4A5560] underline underline-offset-4 hover:text-[#1E2A32] disabled:cursor-not-allowed disabled:opacity-50'
const PLATFORM_NAMES: Record<string, string> = {
  facebook: 'Facebook post',
  notes: 'Substack Note',
  article: 'Substack article',
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

async function fetchAll(table: 'ideas' | 'outputs'): Promise<Row[]> {
  const rows: Row[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    const page = (data ?? []) as Row[]
    rows.push(...page)
    if (page.length < PAGE_SIZE) break
  }
  return rows
}

function download(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function toMarkdown(ideas: Row[], outputs: Row[]): string {
  const byIdea = new Map<string, Row[]>()
  for (const output of outputs) {
    const key = str(output.idea_id)
    byIdea.set(key, [...(byIdea.get(key) ?? []), output])
  }
  const parts: string[] = ['# Studio backup\n']
  for (const idea of ideas) {
    const body = str(idea.body)
    const title = body.split('\n')[0].trim().slice(0, 80) || 'Untitled idea'
    parts.push(`## ${title}`)
    parts.push(
      `Created ${str(idea.created_at).slice(0, 10)}, last edited ${str(idea.updated_at).slice(0, 10)}, status: ${str(idea.status)}\n`,
    )
    parts.push(body.trim() + '\n')
    for (const output of byIdea.get(str(idea.id)) ?? []) {
      const platform = str(output.platform)
      parts.push(`### ${PLATFORM_NAMES[platform] ?? platform}`)
      parts.push(str(output.body).trim() + '\n')
    }
    parts.push('---\n')
  }
  return parts.join('\n')
}

export function ExportBackup() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function run(kind: 'json' | 'md') {
    if (busy) return
    setBusy(true)
    setMessage(null)
    try {
      const [ideas, outputs] = await Promise.all([
        fetchAll('ideas'),
        fetchAll('outputs'),
      ])
      const day = new Date().toISOString().slice(0, 10)
      if (kind === 'json') {
        const payload = { exportedAt: new Date().toISOString(), ideas, outputs }
        download(`studio-backup-${day}.json`, JSON.stringify(payload, null, 2), 'application/json')
      } else {
        download(`studio-backup-${day}.md`, toMarkdown(ideas, outputs), 'text/markdown')
      }
      setMessage(`Exported ${ideas.length} ideas and ${outputs.length} saved versions.`)
    } catch (err) {
      setMessage(`Export failed (${err instanceof Error ? err.message : 'unknown error'}). Nothing was changed.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
      <button type="button" className={linkButton} disabled={busy} onClick={() => void run('json')}>
        {busy ? 'Exporting...' : 'Export backup'}
      </button>
      <button type="button" className={linkButton} disabled={busy} onClick={() => void run('md')}>
        Export as readable text
      </button>
      {message ? <span className="text-sm text-[#6B7680]">{message}</span> : null}
    </div>
  )
}
