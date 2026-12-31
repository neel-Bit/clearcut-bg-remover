import type { BackgroundPreset } from '../types/worker'

const INFERENCE_MAX_SIDE = 1024
const EDITOR_MAX_SIDE = 1536

export interface Point {
  x: number
  y: number
}

export interface RGB {
  r: number
  g: number
  b: number
}

export function fitWithinMaxSide(
  width: number,
  height: number,
  maxSide: number,
): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (longest <= maxSide || longest === 0) {
    return { width, height }
  }
  const scale = maxSide / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export async function loadImageElement(src: string): Promise<HTMLImageElement> {
  const img = new Image()
  img.decoding = 'async'
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('Could not decode image.'))
    img.src = src
  })
  return img
}

/**
 * Downscales huge phone photos (e.g. 4928×6560) to ISNet's native 1024px input
 * size before sending to the worker. Avoids decoding/looping over 30M+ pixels
 * in JavaScript while producing the exact same AI segmentation mask.
 */
export async function prepareInferenceBlob(
  originalImg: HTMLImageElement,
  fallbackBlob: Blob,
): Promise<Blob> {
  const target = fitWithinMaxSide(
    originalImg.naturalWidth,
    originalImg.naturalHeight,
    INFERENCE_MAX_SIDE,
  )
  if (
    target.width === originalImg.naturalWidth &&
    target.height === originalImg.naturalHeight
  ) {
    return fallbackBlob
  }

  const canvas = document.createElement('canvas')
  canvas.width = target.width
  canvas.height = target.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return fallbackBlob

  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(originalImg, 0, 0, target.width, target.height)

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((result) => resolve(result), 'image/jpeg', 0.92)
  })
  return blob ?? fallbackBlob
}

/**
 * Builds the editable working mask canvas (pure white RGB, alpha = opacity)
 * capped to EDITOR_MAX_SIDE for 60fps brush strokes even on 32MP photos.
 */
export async function createEditableMaskCanvas(
  maskBlob: Blob,
  naturalWidth: number,
  naturalHeight: number,
): Promise<HTMLCanvasElement> {
  const size = fitWithinMaxSide(naturalWidth, naturalHeight, EDITOR_MAX_SIDE)
  const maskUrl = URL.createObjectURL(maskBlob)
  try {
    const maskImg = await loadImageElement(maskUrl)
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      throw new Error('Could not initialize mask canvas.')
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(maskImg, 0, 0, size.width, size.height)
    return canvas
  } finally {
    URL.revokeObjectURL(maskUrl)
  }
}

/**
 * Captures the original photo at the exact working mask dimensions so
 * color-aware brush & lasso edge detection run instantaneously offline.
 */
export function extractSourceImageData(
  originalImg: HTMLImageElement,
  width: number,
  height: number,
): ImageData | null {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(originalImg, 0, 0, width, height)
  return ctx.getImageData(0, 0, width, height)
}

/**
 * Weighted perceptual RGB distance ("redmean" approximation) normalized to 0..100.
 * Extra green weighting helps distinguish dark forest foliage from bright grass.
 */
function colorDistance(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const rMean = (r1 + r2) * 0.5
  const dr = r1 - r2
  const dg = g1 - g2
  const db = b1 - b2
  const distSq =
    (2 + rMean / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - rMean) / 256) * db * db
  return (Math.sqrt(distSq) / 765) * 100
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * Samples the average RGB color from a small patch around (cx, cy).
 */
export function samplePatchColor(
  source: ImageData,
  cx: number,
  cy: number,
  halfSize = 3,
): RGB {
  const { width, height, data } = source
  const x0 = Math.max(0, Math.floor(cx) - halfSize)
  const y0 = Math.max(0, Math.floor(cy) - halfSize)
  const x1 = Math.min(width - 1, Math.floor(cx) + halfSize)
  const y1 = Math.min(height - 1, Math.floor(cy) + halfSize)

  let sumR = 0
  let sumG = 0
  let sumB = 0
  let count = 0

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const idx = (y * width + x) * 4
      sumR += data[idx]
      sumG += data[idx + 1]
      sumB += data[idx + 2]
      count += 1
    }
  }

  if (count === 0) return { r: 0, g: 0, b: 0 }
  return { r: sumR / count, g: sumG / count, b: sumB / count }
}

/**
 * Captures only the single-channel alpha array (~4x smaller than RGBA ImageData)
 * so multi-step undo/redo stays fast and lightweight in memory.
 */
export function snapshotMaskAlpha(canvas: HTMLCanvasElement): Uint8Array {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return new Uint8Array(0)
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  const alpha = new Uint8Array(canvas.width * canvas.height)
  for (let i = 0; i < alpha.length; i += 1) {
    alpha[i] = data[i * 4 + 3]
  }
  return alpha
}

export function restoreMaskAlpha(canvas: HTMLCanvasElement, alpha: Uint8Array): void {
  const ctx = canvas.getContext('2d')
  if (!ctx || alpha.length !== canvas.width * canvas.height) return
  const imgData = ctx.createImageData(canvas.width, canvas.height)
  const data = imgData.data
  for (let i = 0; i < alpha.length; i += 1) {
    const idx = i * 4
    data[idx] = 255
    data[idx + 1] = 255
    data[idx + 2] = 255
    data[idx + 3] = alpha[i]
  }
  ctx.putImageData(imgData, 0, 0)
}

/**
 * Paints a smooth, feathered manual Restore or Erase dab onto the alpha mask canvas.
 */
export function paintMaskDab(options: {
  ctx: CanvasRenderingContext2D
  x: number
  y: number
  radius: number
  softness: number // 0..1
  mode: 'restore' | 'erase'
}): void {
  const { ctx, x, y, radius, softness, mode } = options
  const r = Math.max(1, radius)

  ctx.save()
  ctx.globalCompositeOperation = mode === 'restore' ? 'source-over' : 'destination-out'

  if (softness <= 0.02) {
    ctx.fillStyle = 'rgb(255 255 255 / 1)'
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  } else {
    const innerStop = Math.max(0, 1 - softness)
    const grad = ctx.createRadialGradient(x, y, r * innerStop * 0.9, x, y, r)
    grad.addColorStop(0, 'rgb(255 255 255 / 1)')
    grad.addColorStop(1, 'rgb(255 255 255 / 0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.restore()
}

/**
 * Smart color-aware dab: only paints pixels whose color perceptually matches
 * the seed color sampled at the start of the stroke, protecting contrasting edges
 * like golden fur or bright sunlit grass.
 */
function paintSmartMaskDab(options: {
  ctx: CanvasRenderingContext2D
  source: ImageData
  seed: RGB
  x: number
  y: number
  radius: number
  softness: number
  tolerance: number // 0..100
  mode: 'restore' | 'erase'
}): void {
  const { ctx, source, seed, x, y, radius, softness, tolerance, mode } = options
  const width = source.width
  const height = source.height
  const r = Math.max(1, radius)

  const x0 = Math.max(0, Math.floor(x - r))
  const y0 = Math.max(0, Math.floor(y - r))
  const x1 = Math.min(width - 1, Math.ceil(x + r))
  const y1 = Math.min(height - 1, Math.ceil(y + r))
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  if (bw <= 0 || bh <= 0) return

  const maskData = ctx.getImageData(x0, y0, bw, bh)
  const md = maskData.data
  const sd = source.data

  const innerR = r * Math.max(0, 1 - softness)
  const lowTol = tolerance * 0.65
  const highTol = tolerance * 1.25

  for (let py = y0; py <= y1; py += 1) {
    const dy = py - y
    const dy2 = dy * dy
    const rowOff = (py - y0) * bw
    const srcRowOff = py * width

    for (let px = x0; px <= x1; px += 1) {
      const dx = px - x
      const d = Math.sqrt(dx * dx + dy2)
      if (d > r) continue

      const radialFactor =
        softness <= 0.02 || d <= innerR ? 1 : 1 - smoothstep(innerR, r, d)

      const sIdx = (srcRowOff + px) * 4
      const cDist = colorDistance(
        sd[sIdx],
        sd[sIdx + 1],
        sd[sIdx + 2],
        seed.r,
        seed.g,
        seed.b,
      )
      if (cDist >= highTol) continue

      const edgeFactor = cDist <= lowTol ? 1 : 1 - smoothstep(lowTol, highTol, cDist)
      const strength = radialFactor * edgeFactor
      if (strength <= 0.004) continue

      const mIdx = (rowOff + (px - x0)) * 4
      const oldA = md[mIdx + 3]
      md[mIdx] = 255
      md[mIdx + 1] = 255
      md[mIdx + 2] = 255
      if (mode === 'restore') {
        md[mIdx + 3] = Math.round(oldA + (255 - oldA) * strength)
      } else {
        md[mIdx + 3] = Math.round(oldA * (1 - strength))
      }
    }
  }

  ctx.putImageData(maskData, x0, y0)
}

/**
 * Interpolates evenly spaced brush dabs between two pointer coordinates so
 * fast mouse/touch strokes never leave gaps or beads. Supports optional
 * color-aware edge protection.
 */
export function paintMaskStroke(options: {
  ctx: CanvasRenderingContext2D
  fromX: number
  fromY: number
  toX: number
  toY: number
  radius: number
  softness: number
  mode: 'restore' | 'erase'
  edgeDetect?: boolean
  tolerance?: number
  source?: ImageData | null
  seed?: RGB | null
}): void {
  const {
    ctx,
    fromX,
    fromY,
    toX,
    toY,
    radius,
    softness,
    mode,
    edgeDetect = false,
    tolerance = 26,
    source = null,
    seed = null,
  } = options

  const dx = toX - fromX
  const dy = toY - fromY
  const distance = Math.hypot(dx, dy)
  const step = Math.max(1, radius * (edgeDetect ? 0.35 : 0.22))
  const count = Math.max(1, Math.ceil(distance / step))

  for (let i = 0; i <= count; i += 1) {
    const t = count === 0 ? 0 : i / count
    const px = fromX + dx * t
    const py = fromY + dy * t
    if (edgeDetect && source && seed) {
      paintSmartMaskDab({
        ctx,
        source,
        seed,
        x: px,
        y: py,
        radius,
        softness,
        tolerance,
        mode,
      })
    } else {
      paintMaskDab({
        ctx,
        x: px,
        y: py,
        radius,
        softness,
        mode,
      })
    }
  }
}

/**
 * Finds the dominant color cluster inside a rough polygon using coarse 4-bit
 * RGB quantization, so stray edge overlaps (like a sliver of grass or dog fur)
 * don't throw off the target region color.
 */
function findDominantInteriorColor(
  source: ImageData,
  polyMask: Uint8Array,
  x0: number,
  y0: number,
  bw: number,
  bh: number,
): RGB | null {
  const { width, data } = source
  const bins = new Map<number, { count: number; sumR: number; sumG: number; sumB: number }>()

  // Stride slightly on large boxes so dominant-color estimation stays < 3ms
  const stride = bw * bh > 90000 ? 2 : 1
  for (let ly = 0; ly < bh; ly += stride) {
    const rowOff = ly * bw
    const sy = y0 + ly
    const srcRowOff = sy * width
    for (let lx = 0; lx < bw; lx += stride) {
      if (!polyMask[rowOff + lx]) continue
      const sIdx = (srcRowOff + x0 + lx) * 4
      const r = data[sIdx]
      const g = data[sIdx + 1]
      const b = data[sIdx + 2]
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
      let entry = bins.get(key)
      if (!entry) {
        entry = { count: 0, sumR: 0, sumG: 0, sumB: 0 }
        bins.set(key, entry)
      }
      entry.count += 1
      entry.sumR += r
      entry.sumG += g
      entry.sumB += b
    }
  }

  let best: { count: number; sumR: number; sumG: number; sumB: number } | null = null
  for (const entry of bins.values()) {
    if (!best || entry.count > best.count) {
      best = entry
    }
  }
  if (!best || best.count === 0) return null

  const peakR = best.sumR / best.count
  const peakG = best.sumG / best.count
  const peakB = best.sumB / best.count

  // Refine mean by blending nearby similar bins so textured foliage averages cleanly
  let refR = 0
  let refG = 0
  let refB = 0
  let refCount = 0
  for (const entry of bins.values()) {
    const er = entry.sumR / entry.count
    const eg = entry.sumG / entry.count
    const eb = entry.sumB / entry.count
    if (colorDistance(er, eg, eb, peakR, peakG, peakB) <= 18) {
      refR += entry.sumR
      refG += entry.sumG
      refB += entry.sumB
      refCount += entry.count
    }
  }

  if (refCount === 0) return { r: peakR, g: peakG, b: peakB }
  return { r: refR / refCount, g: refG / refCount, b: refB / refCount }
}

/**
 * Applies a closed Lasso polygon to the alpha mask.
 * - With edgeDetect OFF: cleanly fills everything inside the closed shape.
 * - With edgeDetect ON: identifies the dominant region inside your rough loop
 *   (e.g. the forest behind the dog) and runs an edge-aware color-guided flood
 *   fill strictly inside the polygon so contrasting regions (grass, fur) stay safe.
 */
export function applyLassoToMask(options: {
  maskCanvas: HTMLCanvasElement
  points: Point[]
  mode: 'restore' | 'erase'
  softness: number // 0..1
  edgeDetect: boolean
  tolerance: number // 0..100
  source: ImageData | null
}): boolean {
  const { maskCanvas, points, mode, softness, edgeDetect, tolerance, source } = options
  if (points.length < 3) return false

  const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return false

  const width = maskCanvas.width
  const height = maskCanvas.height
  const blurPx = softness > 0.02 ? Math.max(0.5, softness * 6) : 0
  const pad = Math.ceil(blurPx * 2) + 2

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }

  const x0 = Math.max(0, Math.floor(minX) - pad)
  const y0 = Math.max(0, Math.floor(minY) - pad)
  const x1 = Math.min(width - 1, Math.ceil(maxX) + pad)
  const y1 = Math.min(height - 1, Math.ceil(maxY) + pad)
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  if (bw < 3 || bh < 3) return false

  // Rasterize the user's closed polygon into a bbox-sized canvas
  const polyCanvas = document.createElement('canvas')
  polyCanvas.width = bw
  polyCanvas.height = bh
  const polyCtx = polyCanvas.getContext('2d', { willReadFrequently: true })
  if (!polyCtx) return false

  polyCtx.fillStyle = '#ffffff'
  polyCtx.beginPath()
  polyCtx.moveTo(points[0].x - x0, points[0].y - y0)
  for (let i = 1; i < points.length; i += 1) {
    polyCtx.lineTo(points[i].x - x0, points[i].y - y0)
  }
  polyCtx.closePath()
  polyCtx.fill()

  const applySelectionCanvas = (selectionCanvas: HTMLCanvasElement) => {
    ctx.save()
    ctx.globalCompositeOperation = mode === 'restore' ? 'source-over' : 'destination-out'
    if (blurPx > 0.25 && 'filter' in ctx) {
      ctx.filter = `blur(${blurPx.toFixed(1)}px)`
    }
    ctx.drawImage(selectionCanvas, x0, y0)
    ctx.restore()
  }

  // Plain geometric Lasso fill (Edge Detection OFF)
  if (!edgeDetect || !source) {
    applySelectionCanvas(polyCanvas)
    return true
  }

  // Smart Edge Detection inside the rough Lasso shape
  const total = bw * bh
  const polyPixels = polyCtx.getImageData(0, 0, bw, bh).data
  const polyMask = new Uint8Array(total)
  for (let i = 0; i < total; i += 1) {
    if (polyPixels[i * 4 + 3] >= 128) polyMask[i] = 1
  }

  const dominant = findDominantInteriorColor(source, polyMask, x0, y0, bw, bh)
  if (!dominant) {
    applySelectionCanvas(polyCanvas)
    return true
  }

  const sd = source.data
  const selected = new Uint8Array(total)
  const queue = new Int32Array(total)
  let qHead = 0
  let qTail = 0

  const seedTol = tolerance * 0.7
  const globalTol = tolerance * 1.4
  const stepTol = Math.max(7, tolerance * 0.65)

  // Seed flood fill from all interior pixels closely matching the dominant region color
  for (let ly = 0; ly < bh; ly += 1) {
    const rowOff = ly * bw
    const srcRowOff = (y0 + ly) * width
    for (let lx = 0; lx < bw; lx += 1) {
      const idx = rowOff + lx
      if (!polyMask[idx]) continue
      const sIdx = (srcRowOff + x0 + lx) * 4
      const d = colorDistance(
        sd[sIdx],
        sd[sIdx + 1],
        sd[sIdx + 2],
        dominant.r,
        dominant.g,
        dominant.b,
      )
      if (d <= seedTol) {
        selected[idx] = 1
        queue[qTail++] = idx
      }
    }
  }

  // Grow outward across connected similar pixels, stopping cleanly at strong color edges
  while (qHead < qTail) {
    const cur = queue[qHead++]
    const lx = cur % bw
    const ly = (cur - lx) / bw
    const cSrcIdx = ((y0 + ly) * width + x0 + lx) * 4
    const cr = sd[cSrcIdx]
    const cg = sd[cSrcIdx + 1]
    const cb = sd[cSrcIdx + 2]

    // 4-connected neighbors inside the polygon bbox
    const tryNeighbor = (nx: number, ny: number) => {
      if (nx < 0 || nx >= bw || ny < 0 || ny >= bh) return
      const nIdx = ny * bw + nx
      if (selected[nIdx] || !polyMask[nIdx]) return
      const nSrcIdx = ((y0 + ny) * width + x0 + nx) * 4
      const nr = sd[nSrcIdx]
      const ng = sd[nSrcIdx + 1]
      const nb = sd[nSrcIdx + 2]
      if (colorDistance(nr, ng, nb, cr, cg, cb) > stepTol) return
      if (colorDistance(nr, ng, nb, dominant.r, dominant.g, dominant.b) > globalTol) return
      selected[nIdx] = 1
      queue[qTail++] = nIdx
    }

    tryNeighbor(lx - 1, ly)
    tryNeighbor(lx + 1, ly)
    tryNeighbor(lx, ly - 1)
    tryNeighbor(lx, ly + 1)
  }

  // Write soft-feathered boundary alpha onto the selection canvas
  const selCanvas = document.createElement('canvas')
  selCanvas.width = bw
  selCanvas.height = bh
  const selCtx = selCanvas.getContext('2d')
  if (!selCtx) return false

  const selImg = selCtx.createImageData(bw, bh)
  const out = selImg.data
  for (let i = 0; i < total; i += 1) {
    if (!selected[i]) continue
    const oIdx = i * 4
    out[oIdx] = 255
    out[oIdx + 1] = 255
    out[oIdx + 2] = 255
    out[oIdx + 3] = 255
  }
  selCtx.putImageData(selImg, 0, 0)

  applySelectionCanvas(selCanvas)
  return qTail > 0
}

/**
 * Composites the original image with the edited mask canvas at any target size
 * (editor preview size OR full original naturalWidth × naturalHeight for export).
 */
export function compositeCutoutToCanvas(options: {
  target: HTMLCanvasElement
  originalImg: HTMLImageElement
  maskCanvas: HTMLCanvasElement
  background?: BackgroundPreset
}): void {
  const { target, originalImg, maskCanvas, background } = options
  const ctx = target.getContext('2d')
  if (!ctx) return

  const { width, height } = target
  ctx.clearRect(0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'

  // Draw masked foreground first on an isolated layer if a solid backdrop is requested
  if (background && background.kind === 'color') {
    const fgCanvas = document.createElement('canvas')
    fgCanvas.width = width
    fgCanvas.height = height
    const fgCtx = fgCanvas.getContext('2d')
    if (!fgCtx) return

    fgCtx.imageSmoothingEnabled = true
    fgCtx.imageSmoothingQuality = 'high'
    fgCtx.drawImage(originalImg, 0, 0, width, height)
    fgCtx.globalCompositeOperation = 'destination-in'
    fgCtx.drawImage(maskCanvas, 0, 0, width, height)

    ctx.fillStyle = background.hex
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(fgCanvas, 0, 0)
    return
  }

  ctx.drawImage(originalImg, 0, 0, width, height)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(maskCanvas, 0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
}
