import { supabase } from './supabase'
import type { PhotoResult } from '../components/PhotoPicker'

export function readPref(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

export function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Preferences are a convenience only.
  }
}

// Keeps the photo's own proportions (no forced crop). Width only.
export function photoWideUrl(photo: PhotoResult, width = 2400): string {
  const base = photo.rawUrl || photo.regularUrl
  if (!base) return ''
  try {
    const parsed = new URL(base)
    parsed.searchParams.set('w', String(width))
    return parsed.toString()
  } catch {
    return base
  }
}

export function loadImage(src: string, anonymous: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (anonymous) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Failed to load photo.'))
    img.src = src
  })
}

// Fallback when the browser refuses to use the photo in a canvas: fetch it through our own server.
export async function loadProxyImage(url: string): Promise<HTMLImageElement> {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  const token = session?.access_token
  if (!token) throw new Error('Session expired. Please sign in again.')
  const response = await fetch(`/api/photos/image?url=${encodeURIComponent(url)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error('Could not load the photo for export.')
  const objectUrl = URL.createObjectURL(await response.blob())
  try {
    return await loadImage(objectUrl, false)
  } finally {
    // The image has decoded by now, so the temporary URL can go.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 5000)
  }
}

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Canvas export failed.'))
      }, 'image/png')
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Canvas export failed.'))
    }
  })
}

export function timestamp(): string {
  return new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
}

export type DeliveryResult = 'shared' | 'downloaded' | 'cancelled'

// Phones get the share sheet (Save Image, Instagram...). Computers get a normal download.
export async function deliverFiles(files: File[]): Promise<DeliveryResult> {
  const canShareFiles =
    typeof navigator.canShare === 'function' &&
    typeof navigator.share === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    navigator.canShare({ files })
  if (canShareFiles) {
    try {
      await navigator.share({ files })
      return 'shared'
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled'
    }
  }
  for (const file of files) {
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = file.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
    await new Promise<void>((resolve) => setTimeout(resolve, 400))
  }
  return 'downloaded'
}
