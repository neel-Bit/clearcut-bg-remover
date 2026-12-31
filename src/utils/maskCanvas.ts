import type { BackgroundPreset } from '../types/worker'
import {
  computeSmartLassoSelection,
  paintConnectedSmartDab,
  rgbToLab,
  type LabColor,
  type Point,
} from './smartSegment'

export type { LabColor, Point }

const INFERENCE_MAX_SIDE = 1024
const EDITOR_MAX_SIDE = 1536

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
 * Samples the average CIE L*a*b* color from a small patch around (cx, cy).
 */
export function samplePatchLab(
  source: ImageData,
  cx: number,
  cy: number,
  halfSize = 3,
): LabColor {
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

  if (count === 0) return { L: 0, a: 0, b: 0 }
  return rgbToLab(
    Math.round(sumR / count),
    Math.round(sumG / count),
    Math.round(sumB / count),
  )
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
 * Interpolates evenly spaced brush dabs between two pointer coordinates so
 * fast mouse/touch strokes never leave gaps or beads. Supports connected
 * CIE L*a*b* edge-protected painting.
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
  seedLab?: LabColor | null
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
    tolerance = 30,
    source = null,
    seedLab = null,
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
    if (edgeDetect && source && seedLab) {
      paintConnectedSmartDab({
        ctx,
        source,
        seedLab,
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
 * Applies a closed Lasso polygon to the alpha mask.
 * - With edgeDetect OFF: cleanly fills everything inside the closed shape.
 * - With edgeDetect ON: runs our GrabCut-inspired Inside-vs-Outside CIE L*a*b*
 *   multi-cluster segmentation with bilateral MRF smoothing and hole cleanup.
 */
export function applyLassoToMask(options: {
  maskCanvas: HTMLCanvasElement
  points: Point[]
  mode: 'restore' | 'erase'
  softness: number // 0..1
  edgeDetect: boolean
  tolerance: number // 8..60
  source: ImageData | null
}): boolean {
  const { maskCanvas, points, mode, softness, edgeDetect, tolerance, source } = options
  if (points.length < 3) return false

  const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return false

  // Plain geometric Lasso fill (Edge Detection OFF)
  if (!edgeDetect || !source) {
    const blurPx = softness > 0.02 ? Math.max(0.5, softness * 6) : 0
    ctx.save()
    ctx.globalCompositeOperation = mode === 'restore' ? 'source-over' : 'destination-out'
    if (blurPx > 0.25 && 'filter' in ctx) {
      ctx.filter = `blur(${blurPx.toFixed(1)}px)`
    }
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.moveTo(points[0].x, points[0].y)
    for (let i = 1; i < points.length; i += 1) {
      ctx.lineTo(points[i].x, points[i].y)
    }
    ctx.closePath()
    ctx.fill()
    ctx.restore()
    return true
  }

  // Overhauled GrabCut-inspired CIE L*a*b* edge-aware segmentation
  const result = computeSmartLassoSelection({
    source,
    points,
    tolerance,
    softness,
  })
  if (!result) return false

  ctx.save()
  ctx.globalCompositeOperation = mode === 'restore' ? 'source-over' : 'destination-out'
  ctx.drawImage(result.canvas, result.x, result.y, result.width, result.height)
  ctx.restore()
  return true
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

/**
 * Applies a computed ROI removal mask (0 = keep, 255 = remove) to the working
 * alpha mask canvas via smooth destination-out compositing.
 */
export function applyRemoveMaskROI(options: {
  maskCanvas: HTMLCanvasElement
  x: number
  y: number
  width: number
  height: number
  removeMask: Uint8Array
}): void {
  const { maskCanvas, x, y, width, height, removeMask } = options
  const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || width <= 0 || height <= 0) return

  const tmp = document.createElement('canvas')
  tmp.width = width
  tmp.height = height
  const tmpCtx = tmp.getContext('2d')
  if (!tmpCtx) return

  const img = tmpCtx.createImageData(width, height)
  const d = img.data
  for (let i = 0; i < removeMask.length; i += 1) {
    const o = i * 4
    d[o] = 255
    d[o + 1] = 255
    d[o + 2] = 255
    d[o + 3] = removeMask[i]
  }
  tmpCtx.putImageData(img, 0, 0)

  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.drawImage(tmp, x, y, width, height)
  ctx.restore()
}

/**
 * Creates a crisp 45° blue-violet diagonal stripe pattern canvas matching the
 * smart selection highlight look while keeping the underlying photo legible.
 */
function buildStripeTileCanvas(): HTMLCanvasElement {
  const size = 24
  const tile = document.createElement('canvas')
  tile.width = size
  tile.height = size
  const tctx = tile.getContext('2d')
  if (!tctx) return tile

  // Soft blue-violet translucent base fill
  tctx.fillStyle = 'rgba(79, 124, 246, 0.34)'
  tctx.fillRect(0, 0, size, size)

  // Crisp diagonal stripes
  tctx.strokeStyle = 'rgba(147, 197, 253, 0.60)'
  tctx.lineWidth = 7
  tctx.beginPath()
  tctx.moveTo(-size, size)
  tctx.lineTo(size, -size)
  tctx.moveTo(0, size * 2)
  tctx.lineTo(size * 2, 0)
  tctx.moveTo(-size * 0.5, size * 0.5)
  tctx.lineTo(size * 0.5, -size * 0.5)
  tctx.stroke()

  return tile
}

/**
 * Renders the smart-detected removal area with a translucent blue-violet
 * diagonal stripe fill and subtle outer edge tint onto the overlay canvas.
 */
export function renderStripedMaskOverlay(options: {
  target: HTMLCanvasElement
  canvasWidth: number
  canvasHeight: number
  x: number
  y: number
  width: number
  height: number
  removeMask: Uint8Array
}): void {
  const { target, canvasWidth, canvasHeight, x, y, width, height, removeMask } = options
  if (target.width !== canvasWidth || target.height !== canvasHeight) {
    target.width = canvasWidth
    target.height = canvasHeight
  }
  const ctx = target.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvasWidth, canvasHeight)

  // Render ROI alpha shape first
  const roiCanvas = document.createElement('canvas')
  roiCanvas.width = width
  roiCanvas.height = height
  const roiCtx = roiCanvas.getContext('2d')
  if (!roiCtx) return

  const maskImg = roiCtx.createImageData(width, height)
  const md = maskImg.data
  for (let i = 0; i < removeMask.length; i += 1) {
    const o = i * 4
    md[o] = 255
    md[o + 1] = 255
    md[o + 2] = 255
    md[o + 3] = removeMask[i]
  }
  roiCtx.putImageData(maskImg, 0, 0)

  // Fill with diagonal blue-violet gradient + stripe pattern clipped to mask
  const stripeCanvas = document.createElement('canvas')
  stripeCanvas.width = width
  stripeCanvas.height = height
  const sCtx = stripeCanvas.getContext('2d')
  if (!sCtx) return

  const tile = buildStripeTileCanvas()
  const pattern = sCtx.createPattern(tile, 'repeat')
  if (pattern) {
    sCtx.fillStyle = pattern
    sCtx.fillRect(0, 0, width, height)
  } else {
    sCtx.fillStyle = 'rgba(99, 102, 241, 0.42)'
    sCtx.fillRect(0, 0, width, height)
  }

  // Add subtle sky-to-violet gradient wash over the stripes for visual depth
  const grad = sCtx.createLinearGradient(0, 0, width, height)
  grad.addColorStop(0, 'rgba(56, 189, 248, 0.24)')
  grad.addColorStop(0.55, 'rgba(99, 102, 241, 0.16)')
  grad.addColorStop(1, 'rgba(139, 92, 246, 0.30)')
  sCtx.fillStyle = grad
  sCtx.fillRect(0, 0, width, height)

  sCtx.globalCompositeOperation = 'destination-in'
  sCtx.drawImage(roiCanvas, 0, 0)

  ctx.drawImage(stripeCanvas, x, y, width, height)
}

