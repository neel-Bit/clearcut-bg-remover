import type { BackgroundPreset } from '../types/worker'
import { compositeCutoutToCanvas } from './maskCanvas'

export function normalizeHex(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned
      .split('')
      .map((ch) => ch + ch)
      .join('')
    return `#${expanded.toUpperCase()}`
  }
  return null
}

function makeDownloadFilename(originalName: string, background: BackgroundPreset): string {
  const base = originalName.replace(/\.[^/.]+$/, '').trim() || 'image'
  const safeBase = base.replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
  const suffix =
    background.kind === 'transparent'
      ? 'cutout'
      : `cutout-${background.hex.slice(1).toLowerCase()}`
  return `${safeBase || 'image'}-${suffix}.png`
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function downloadEditedPng(options: {
  originalImg: HTMLImageElement
  maskCanvas: HTMLCanvasElement
  originalName: string
  background: BackgroundPreset
}): Promise<string> {
  const { originalImg, maskCanvas, originalName, background } = options
  const filename = makeDownloadFilename(originalName, background)

  const width = originalImg.naturalWidth
  const height = originalImg.naturalHeight
  const exportCanvas = document.createElement('canvas')
  exportCanvas.width = width
  exportCanvas.height = height

  compositeCutoutToCanvas({
    target: exportCanvas,
    originalImg,
    maskCanvas,
    background,
  })

  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    exportCanvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Could not encode PNG image.'))
      },
      'image/png',
      1,
    )
  })

  triggerDownload(pngBlob, filename)
  return filename
}
