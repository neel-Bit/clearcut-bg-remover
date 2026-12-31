import type { BackgroundPreset } from '../types/worker'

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
  const suffix = background.kind === 'transparent' ? 'cutout' : `cutout-${background.hex.slice(1).toLowerCase()}`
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
  // Delay revocation slightly so slow browsers finish reading the blob
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function downloadResultPng(options: {
  resultBlob: Blob
  resultUrl: string
  originalName: string
  background: BackgroundPreset
  naturalWidth: number
  naturalHeight: number
}): Promise<string> {
  const { resultBlob, resultUrl, originalName, background, naturalWidth, naturalHeight } = options
  const filename = makeDownloadFilename(originalName, background)

  // Preserve the exact lossless PNG returned by @imgly/background-removal
  if (background.kind === 'transparent') {
    triggerDownload(resultBlob, filename)
    return filename
  }

  // Composite the selected solid background color at full original resolution
  const img = new Image()
  img.decoding = 'sync'
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('Could not decode cutout image for export.'))
    img.src = resultUrl
  })

  const width = naturalWidth || img.naturalWidth
  const height = naturalHeight || img.naturalHeight
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height

  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Could not create drawing canvas for export.')
  }

  ctx.fillStyle = background.hex
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(img, 0, 0, width, height)

  const compositedBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Could not encode PNG image.'))
      },
      'image/png',
      1,
    )
  })

  triggerDownload(compositedBlob, filename)
  return filename
}
