import { labDistance, rgbToLab } from './smartSegment'
import type { Point } from './smartSegment'

export interface CircleRemoveInput {
  /** Full working-canvas RGBA source pixels */
  rgba: Uint8ClampedArray
  width: number
  height: number
  /** Current cutout mask alpha (0..255, length = width * height) */
  currentAlpha: Uint8Array
  /** Original AI foreground alpha (0..255, length = width * height) */
  aiAlpha: Uint8Array
  /** Raw user-drawn stroke points in working-canvas coordinates */
  points: Point[]
  /** Brush diameter in working-canvas pixels (defines rough edge-snap band width) */
  strokeWidth: number
  /** 0..100: lower protects kept object more strictly; higher removes more aggressively */
  sensitivity: number
}

export interface CircleRemoveResult {
  x: number
  y: number
  width: number
  height: number
  /** 0..255 per ROI pixel: 255 = remove, 0 = keep */
  removeMask: Uint8Array
  /** Number of pixels significantly selected for removal */
  removedPixelCount: number
  /** Number of pixels inside the rough loop preserved as part of the object to keep */
  keptInsideLoopCount: number
}

interface LabCluster {
  L: number
  a: number
  b: number
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * Closes a user-drawn rough loop smoothly.
 * If both endpoints lie close to the image border (edge-hugging strokes like
 * circling the whole left side of a photo), snaps them to the border and walks
 * the shorter perimeter path so the corner region is cleanly enclosed.
 */
export function closeRoughLoop(points: Point[], width: number, height: number): Point[] {
  if (points.length < 2) return points
  const closed = points.map((p) => ({
    x: clamp(p.x, 0, width - 1),
    y: clamp(p.y, 0, height - 1),
  }))

  const first = closed[0]
  const last = closed[closed.length - 1]
  const directGap = Math.hypot(last.x - first.x, last.y - first.y)

  if (directGap <= Math.max(24, Math.min(width, height) * 0.06)) {
    return closed
  }

  const edgeThreshold = Math.max(20, Math.min(width, height) * 0.14)
  const snapToEdge = (pt: Point): { point: Point; perimeterT: number } | null => {
    const dTop = pt.y
    const dRight = width - 1 - pt.x
    const dBottom = height - 1 - pt.y
    const dLeft = pt.x
    const minD = Math.min(dTop, dRight, dBottom, dLeft)
    if (minD > edgeThreshold) return null

    const w = width - 1
    const h = height - 1
    if (minD === dTop) return { point: { x: pt.x, y: 0 }, perimeterT: pt.x }
    if (minD === dRight) return { point: { x: w, y: pt.y }, perimeterT: w + pt.y }
    if (minD === dBottom) return { point: { x: pt.x, y: h }, perimeterT: w + h + (w - pt.x) }
    return { point: { x: 0, y: pt.y }, perimeterT: 2 * w + h + (h - pt.y) }
  }

  const startSnap = snapToEdge(first)
  const endSnap = snapToEdge(last)
  if (!startSnap || !endSnap) {
    return closed
  }

  const w = width - 1
  const h = height - 1
  const P = 2 * (w + h)
  const corners: Array<{ t: number; pt: Point }> = [
    { t: 0, pt: { x: 0, y: 0 } },
    { t: w, pt: { x: w, y: 0 } },
    { t: w + h, pt: { x: w, y: h } },
    { t: 2 * w + h, pt: { x: 0, y: h } },
  ]

  const cwDist = (startSnap.perimeterT - endSnap.perimeterT + P) % P
  const ccwDist = (endSnap.perimeterT - startSnap.perimeterT + P) % P

  const result = [{ ...startSnap.point }, ...closed, { ...endSnap.point }]

  if (cwDist <= ccwDist) {
    // Walk clockwise from endSnap -> startSnap
    const sorted = corners
      .map((c) => ({ offset: (c.t - endSnap.perimeterT + P) % P, pt: c.pt }))
      .filter((c) => c.offset > 0.5 && c.offset < cwDist - 0.5)
      .sort((a, b) => a.offset - b.offset)
    for (const c of sorted) result.push(c.pt)
  } else {
    // Walk counter-clockwise from endSnap -> startSnap
    const sorted = corners
      .map((c) => ({ offset: (endSnap.perimeterT - c.t + P) % P, pt: c.pt }))
      .filter((c) => c.offset > 0.5 && c.offset < ccwDist - 0.5)
      .sort((a, b) => a.offset - b.offset)
    for (const c of sorted) result.push(c.pt)
  }

  return result
}

/**
 * Pure TypeScript even-odd polygon scanline rasterizer (no DOM/Canvas required).
 */
function rasterizePolygon(
  points: Point[],
  x0: number,
  y0: number,
  scale: number,
  gw: number,
  gh: number,
): Uint8Array {
  const mask = new Uint8Array(gw * gh)
  const n = points.length
  if (n < 3) return mask

  const px = new Float32Array(n)
  const py = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    px[i] = (points[i].x - x0) * scale
    py[i] = (points[i].y - y0) * scale
  }

  const hits: number[] = []
  for (let y = 0; y < gh; y += 1) {
    const sy = y + 0.5
    hits.length = 0
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const y1 = py[j]
      const y2 = py[i]
      if ((y1 <= sy && y2 > sy) || (y2 <= sy && y1 > sy)) {
        const t = (sy - y1) / (y2 - y1)
        hits.push(px[j] + t * (px[i] - px[j]))
      }
    }
    if (hits.length < 2) continue
    hits.sort((a, b) => a - b)
    const row = y * gw
    for (let k = 0; k + 1 < hits.length; k += 2) {
      const start = Math.max(0, Math.ceil(hits[k] - 0.5))
      const end = Math.min(gw - 1, Math.floor(hits[k + 1] - 0.5))
      for (let x = start; x <= end; x += 1) {
        mask[row + x] = 1
      }
    }
  }
  return mask
}

/**
 * Pure TypeScript thick polyline rasterizer for the user's rough stroke band.
 */
function rasterizeStrokeBand(
  points: Point[],
  x0: number,
  y0: number,
  scale: number,
  gw: number,
  gh: number,
  radius: number,
): Uint8Array {
  const band = new Uint8Array(gw * gh)
  if (points.length === 0) return band
  const r = Math.max(1.5, radius)
  const r2 = r * r
  const pad = Math.ceil(r) + 1

  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]
    const b = points[Math.min(points.length - 1, i + 1)]
    const ax = (a.x - x0) * scale
    const ay = (a.y - y0) * scale
    const bx = (b.x - x0) * scale
    const by = (b.y - y0) * scale

    const minX = Math.max(0, Math.floor(Math.min(ax, bx)) - pad)
    const maxX = Math.min(gw - 1, Math.ceil(Math.max(ax, bx)) + pad)
    const minY = Math.max(0, Math.floor(Math.min(ay, by)) - pad)
    const maxY = Math.min(gh - 1, Math.ceil(Math.max(ay, by)) + pad)

    const abx = bx - ax
    const aby = by - ay
    const abLenSq = abx * abx + aby * aby

    for (let y = minY; y <= maxY; y += 1) {
      const row = y * gw
      for (let x = minX; x <= maxX; x += 1) {
        if (band[row + x]) continue
        let t = 0
        if (abLenSq > 1e-6) {
          t = clamp(((x - ax) * abx + (y - ay) * aby) / abLenSq, 0, 1)
        }
        const dx = x - (ax + t * abx)
        const dy = y - (ay + t * aby)
        if (dx * dx + dy * dy <= r2) {
          band[row + x] = 1
        }
      }
    }
  }
  return band
}

/**
 * Separable [1, 2, 1] / 4 blur in RGB space to suppress sensor noise & pores.
 */
function smoothRgbGrid(src: Float32Array, width: number, height: number): Float32Array {
  const temp = new Float32Array(src.length)
  const out = new Float32Array(src.length)

  for (let y = 0; y < height; y += 1) {
    const row = y * width
    for (let x = 0; x < width; x += 1) {
      const xm = x > 0 ? x - 1 : 0
      const xp = x < width - 1 ? x + 1 : width - 1
      const i0 = (row + xm) * 3
      const i1 = (row + x) * 3
      const i2 = (row + xp) * 3
      temp[i1] = (src[i0] + src[i1] * 2 + src[i2]) * 0.25
      temp[i1 + 1] = (src[i0 + 1] + src[i1 + 1] * 2 + src[i2 + 1]) * 0.25
      temp[i1 + 2] = (src[i0 + 2] + src[i1 + 2] * 2 + src[i2 + 2]) * 0.25
    }
  }

  for (let y = 0; y < height; y += 1) {
    const ym = y > 0 ? y - 1 : 0
    const yp = y < height - 1 ? y + 1 : height - 1
    for (let x = 0; x < width; x += 1) {
      const i0 = (ym * width + x) * 3
      const i1 = (y * width + x) * 3
      const i2 = (yp * width + x) * 3
      out[i1] = (temp[i0] + temp[i1] * 2 + temp[i2]) * 0.25
      out[i1 + 1] = (temp[i0 + 1] + temp[i1 + 1] * 2 + temp[i2 + 1]) * 0.25
      out[i1 + 2] = (temp[i0 + 2] + temp[i1 + 2] * 2 + temp[i2 + 2]) * 0.25
    }
  }

  return out
}

/**
 * Deterministic farthest-point k-means++ color clustering in CIE L*a*b*.
 */
function buildLabClusters(
  sL: Float32Array,
  sA: Float32Array,
  sB: Float32Array,
  count: number,
  maxK = 6,
): LabCluster[] {
  if (count === 0) return []
  const k = Math.min(maxK, Math.max(1, Math.floor(count / 20)))
  if (k === 1) {
    let sumL = 0
    let sumA = 0
    let sumB = 0
    for (let i = 0; i < count; i += 1) {
      sumL += sL[i]
      sumA += sA[i]
      sumB += sB[i]
    }
    return [{ L: sumL / count, a: sumA / count, b: sumB / count }]
  }

  const cL = new Float32Array(k)
  const cA = new Float32Array(k)
  const cB = new Float32Array(k)
  cL[0] = sL[Math.floor(count / 2)]
  cA[0] = sA[Math.floor(count / 2)]
  cB[0] = sB[Math.floor(count / 2)]

  const minD = new Float32Array(count)
  minD.fill(Infinity)
  for (let c = 1; c < k; c += 1) {
    let bestIdx = 0
    let bestDist = -1
    for (let i = 0; i < count; i += 1) {
      const d = labDistance(sL[i], sA[i], sB[i], cL[c - 1], cA[c - 1], cB[c - 1], 0.72)
      if (d < minD[i]) minD[i] = d
      if (minD[i] > bestDist) {
        bestDist = minD[i]
        bestIdx = i
      }
    }
    cL[c] = sL[bestIdx]
    cA[c] = sA[bestIdx]
    cB[c] = sB[bestIdx]
  }

  const sumL = new Float32Array(k)
  const sumA = new Float32Array(k)
  const sumB = new Float32Array(k)
  const counts = new Int32Array(k)

  for (let iter = 0; iter < 5; iter += 1) {
    sumL.fill(0)
    sumA.fill(0)
    sumB.fill(0)
    counts.fill(0)
    for (let i = 0; i < count; i += 1) {
      let bestC = 0
      let bestDist = Infinity
      for (let c = 0; c < k; c += 1) {
        const d = labDistance(sL[i], sA[i], sB[i], cL[c], cA[c], cB[c], 0.72)
        if (d < bestDist) {
          bestDist = d
          bestC = c
        }
      }
      sumL[bestC] += sL[i]
      sumA[bestC] += sA[i]
      sumB[bestC] += sB[i]
      counts[bestC] += 1
    }
    for (let c = 0; c < k; c += 1) {
      if (counts[c] > 0) {
        cL[c] = sumL[c] / counts[c]
        cA[c] = sumA[c] / counts[c]
        cB[c] = sumB[c] / counts[c]
      }
    }
  }

  const out: LabCluster[] = []
  for (let c = 0; c < k; c += 1) {
    if (counts[c] > 0) out.push({ L: cL[c], a: cA[c], b: cB[c] })
  }
  return out
}

function minClusterDist(
  L: number,
  a: number,
  b: number,
  clusters: LabCluster[],
  lightnessWeight: number,
): number {
  let best = Infinity
  for (let i = 0; i < clusters.length; i += 1) {
    const cl = clusters[i]
    const d = labDistance(L, a, b, cl.L, cl.a, cl.b, lightnessWeight)
    if (d < best) best = d
  }
  return best
}

/**
 * Min-heap for fast geodesic edge-barrier Dijkstra (O(N log N)).
 */
class MinHeap {
  private keys: Float32Array
  private vals: Int32Array
  size = 0

  constructor(initialCapacity: number) {
    this.keys = new Float32Array(initialCapacity)
    this.vals = new Int32Array(initialCapacity)
  }

  private grow(): void {
    const nextCap = this.keys.length * 2
    const nk = new Float32Array(nextCap)
    const nv = new Int32Array(nextCap)
    nk.set(this.keys)
    nv.set(this.vals)
    this.keys = nk
    this.vals = nv
  }

  push(key: number, val: number): void {
    if (this.size >= this.keys.length) this.grow()
    let i = this.size++
    this.keys[i] = key
    this.vals[i] = val
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.keys[p] <= this.keys[i]) break
      const tk = this.keys[p]
      this.keys[p] = this.keys[i]
      this.keys[i] = tk
      const tv = this.vals[p]
      this.vals[p] = this.vals[i]
      this.vals[i] = tv
      i = p
    }
  }

  pop(): number {
    const top = this.vals[0]
    this.size -= 1
    if (this.size > 0) {
      this.keys[0] = this.keys[this.size]
      this.vals[0] = this.vals[this.size]
      let i = 0
      while (true) {
        const l = i * 2 + 1
        const r = l + 1
        let smallest = i
        if (l < this.size && this.keys[l] < this.keys[smallest]) smallest = l
        if (r < this.size && this.keys[r] < this.keys[smallest]) smallest = r
        if (smallest === i) break
        const tk = this.keys[smallest]
        this.keys[smallest] = this.keys[i]
        this.keys[i] = tk
        const tv = this.vals[smallest]
        this.vals[smallest] = this.vals[i]
        this.vals[i] = tv
        i = smallest
      }
    }
    return top
  }

  peekKey(): number {
    return this.keys[0]
  }
}

/**
 * Multi-source geodesic edge-barrier distance transform.
 * Floods smoothly through uniform skin/hair/fur/wall regions and hits a steep
 * cost wall at strong CIE L*a*b* and gradient boundaries.
 */
function computeGeodesicDistance(
  seeds: Uint8Array,
  seedLabel: number,
  activeMask: Uint8Array,
  gL: Float32Array,
  gA: Float32Array,
  gB: Float32Array,
  grad: Float32Array,
  gw: number,
  gh: number,
  edgeScale: number,
  spatialCost: number,
): Float32Array {
  const total = gw * gh
  const dist = new Float32Array(total)
  dist.fill(1e9)
  const heap = new MinHeap(Math.max(1024, Math.floor(total * 0.25)))

  for (let i = 0; i < total; i += 1) {
    if (seeds[i] === seedLabel) {
      dist[i] = 0
      heap.push(0, i)
    }
  }

  while (heap.size > 0) {
    const d = heap.peekKey()
    const u = heap.pop()
    if (d > dist[u] + 1e-5) continue

    const ux = u % gw
    const uy = (u - ux) / gw
    const uL = gL[u]
    const uA = gA[u]
    const uB = gB[u]

    const relax = (nx: number, ny: number, stepLen: number) => {
      if (nx < 0 || nx >= gw || ny < 0 || ny >= gh) return
      const v = ny * gw + nx
      if (!activeMask[v]) return
      const colorStep = labDistance(uL, uA, uB, gL[v], gA[v], gB[v], 0.80)
      const gradWall = (grad[u] + grad[v]) * 0.5
      // Quadratic barrier strongly penalizes crossing object silhouettes while
      // letting paths glide freely across gently shaded skin, hair, or walls.
      const edgeCost = (colorStep * colorStep * 0.095 + gradWall * 0.46) * edgeScale
      const nextDist = d + stepLen * (spatialCost + edgeCost)
      if (nextDist < dist[v]) {
        dist[v] = nextDist
        heap.push(nextDist, v)
      }
    }

    relax(ux - 1, uy, 1)
    relax(ux + 1, uy, 1)
    relax(ux, uy - 1, 1)
    relax(ux, uy + 1, 1)
    relax(ux - 1, uy - 1, 1.414)
    relax(ux + 1, uy - 1, 1.414)
    relax(ux - 1, uy + 1, 1.414)
    relax(ux + 1, uy + 1, 1.414)
  }

  return dist
}

/**
 * Multi-source Manhattan BFS distance inside `mask` from starting cells.
 */
function bfsDistance(
  startMask: Uint8Array,
  validMask: Uint8Array,
  gw: number,
  gh: number,
): Int32Array {
  const total = gw * gh
  const dist = new Int32Array(total)
  dist.fill(1_000_000)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0
  for (let i = 0; i < total; i += 1) {
    if (startMask[i]) {
      dist[i] = 0
      queue[tail++] = i
    }
  }
  while (head < tail) {
    const u = queue[head++]
    const nd = dist[u] + 1
    const ux = u % gw
    const uy = (u - ux) / gw
    if (ux > 0 && validMask[u - 1] && dist[u - 1] > nd) {
      dist[u - 1] = nd
      queue[tail++] = u - 1
    }
    if (ux < gw - 1 && validMask[u + 1] && dist[u + 1] > nd) {
      dist[u + 1] = nd
      queue[tail++] = u + 1
    }
    if (uy > 0 && validMask[u - gw] && dist[u - gw] > nd) {
      dist[u - gw] = nd
      queue[tail++] = u - gw
    }
    if (uy < gh - 1 && validMask[u + gw] && dist[u + gw] > nd) {
      dist[u + gw] = nd
      queue[tail++] = u + gw
    }
  }
  return dist
}

/**
 * Cleans tiny isolated removal specks and fills tiny holes inside the removal mask.
 */
function cleanupRemoveMask(
  labels: Uint8Array,
  polyMask: Uint8Array,
  gw: number,
  gh: number,
  polyArea: number,
): void {
  const total = gw * gh
  const visited = new Uint8Array(total)
  const queue = new Int32Array(total)
  const minRemoveIsland = Math.max(14, Math.floor(polyArea * 0.006))
  const maxHoleFill = Math.max(18, Math.floor(polyArea * 0.025))

  // Remove tiny stray specks marked for removal
  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i] || !labels[i] || visited[i]) continue
    let head = 0
    let tail = 0
    queue[tail++] = i
    visited[i] = 1
    while (head < tail) {
      const cur = queue[head++]
      const x = cur % gw
      const y = (cur - x) / gw
      if (x > 0 && polyMask[cur - 1] && labels[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1
        queue[tail++] = cur - 1
      }
      if (x < gw - 1 && polyMask[cur + 1] && labels[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1
        queue[tail++] = cur + 1
      }
      if (y > 0 && polyMask[cur - gw] && labels[cur - gw] && !visited[cur - gw]) {
        visited[cur - gw] = 1
        queue[tail++] = cur - gw
      }
      if (y < gh - 1 && polyMask[cur + gw] && labels[cur + gw] && !visited[cur + gw]) {
        visited[cur + gw] = 1
        queue[tail++] = cur + gw
      }
    }
    if (tail < minRemoveIsland) {
      for (let j = 0; j < tail; j += 1) labels[queue[j]] = 0
    }
  }

  // Fill tiny interior pinholes fully surrounded by removed pixels (not touching boundary)
  visited.fill(0)
  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i] || labels[i] || visited[i]) continue
    let head = 0
    let tail = 0
    let touchesEdge = false
    queue[tail++] = i
    visited[i] = 1
    while (head < tail) {
      const cur = queue[head++]
      const x = cur % gw
      const y = (cur - x) / gw
      if (
        x === 0 ||
        x === gw - 1 ||
        y === 0 ||
        y === gh - 1 ||
        !polyMask[cur - 1] ||
        !polyMask[cur + 1] ||
        !polyMask[cur - gw] ||
        !polyMask[cur + gw]
      ) {
        touchesEdge = true
      }
      if (x > 0 && polyMask[cur - 1] && !labels[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1
        queue[tail++] = cur - 1
      }
      if (x < gw - 1 && polyMask[cur + 1] && !labels[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1
        queue[tail++] = cur + 1
      }
      if (y > 0 && polyMask[cur - gw] && !labels[cur - gw] && !visited[cur - gw]) {
        visited[cur - gw] = 1
        queue[tail++] = cur - gw
      }
      if (y < gh - 1 && polyMask[cur + gw] && !labels[cur + gw] && !visited[cur + gw]) {
        visited[cur + gw] = 1
        queue[tail++] = cur + gw
      }
    }
    if (!touchesEdge && tail <= maxHoleFill) {
      for (let j = 0; j < tail; j += 1) labels[queue[j]] = 1
    }
  }
}

/**
 * Separable O(N) box mean filter for fast guided alpha edge matting.
 */
function boxMean(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const temp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const r = Math.max(1, radius)

  for (let y = 0; y < height; y += 1) {
    const row = y * width
    let sum = 0
    for (let x = -r; x <= r; x += 1) {
      sum += src[row + clamp(x, 0, width - 1)]
    }
    const denom = 2 * r + 1
    temp[row] = sum / denom
    for (let x = 1; x < width; x += 1) {
      const addIdx = row + Math.min(width - 1, x + r)
      const subIdx = row + Math.max(0, x - r - 1)
      sum += src[addIdx] - src[subIdx]
      temp[row + x] = sum / denom
    }
  }

  for (let x = 0; x < width; x += 1) {
    let sum = 0
    for (let y = -r; y <= r; y += 1) {
      sum += temp[clamp(y, 0, height - 1) * width + x]
    }
    const denom = 2 * r + 1
    out[x] = sum / denom
    for (let y = 1; y < height; y += 1) {
      const addIdx = Math.min(height - 1, y + r) * width + x
      const subIdx = Math.max(0, y - r - 1) * width + x
      sum += temp[addIdx] - temp[subIdx]
      out[y * width + x] = sum / denom
    }
  }

  return out
}

/**
 * Fast grayscale Guided Filter (He et al.) to align soft alpha edges tightly
 * to hair, ear, fur, and clothing contours without halos or jagged stair-steps.
 */
function guidedFilterAlpha(
  guideGray: Float32Array,
  prob: Float32Array,
  width: number,
  height: number,
  radius = 3,
  eps = 0.008,
): Float32Array {
  const total = width * height
  const meanI = boxMean(guideGray, width, height, radius)
  const meanP = boxMean(prob, width, height, radius)

  const II = new Float32Array(total)
  const IP = new Float32Array(total)
  for (let i = 0; i < total; i += 1) {
    const g = guideGray[i]
    II[i] = g * g
    IP[i] = g * prob[i]
  }

  const meanII = boxMean(II, width, height, radius)
  const meanIP = boxMean(IP, width, height, radius)

  const a = new Float32Array(total)
  const b = new Float32Array(total)
  for (let i = 0; i < total; i += 1) {
    const covIP = meanIP[i] - meanI[i] * meanP[i]
    const varI = Math.max(0, meanII[i] - meanI[i] * meanI[i])
    const ai = covIP / (varI + eps)
    a[i] = ai
    b[i] = meanP[i] - ai * meanI[i]
  }

  const meanA = boxMean(a, width, height, radius)
  const meanB = boxMean(b, width, height, radius)
  const out = new Float32Array(total)
  for (let i = 0; i < total; i += 1) {
    out[i] = clamp(meanA[i] * guideGray[i] + meanB[i], 0, 1)
  }
  return out
}

/**
 * Detects the object to keep inside/adjacent to the user's rough removal circle
 * and returns a crisp, edge-snapped alpha mask of everything else to REMOVE.
 *
 * Combines:
 *   1. Smart edge-aware loop closure (handles open/edge-hugging circles)
 *   2. Automatic trimap (Definite Keep outside, Definite Remove core, Uncertain band)
 *   3. Multi-source CIE L*a*b* + Sobel Geodesic Edge-Barrier distances
 *   4. Multi-cluster Keep-vs-Remove perceptual color models + AI continuity prior
 *   5. Bilateral MRF relaxation + connected speckle/hole cleanup + Guided Filter
 */
export function computeCircleRemoveMask(input: CircleRemoveInput): CircleRemoveResult | null {
  const { rgba, width: imgW, height: imgH, currentAlpha, aiAlpha, points, strokeWidth, sensitivity } = input
  if (points.length < 3 || imgW < 8 || imgH < 8) return null

  const closedPoints = closeRoughLoop(points, imgW, imgH)
  if (closedPoints.length < 3) return null

  // Bounding box around rough loop
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of closedPoints) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }

  const rawW = Math.max(1, Math.ceil(maxX) - Math.floor(minX) + 1)
  const rawH = Math.max(1, Math.ceil(maxY) - Math.floor(minY) + 1)
  const pad = clamp(Math.round(Math.max(rawW, rawH) * 0.22), 28, 96)

  const x0 = Math.max(0, Math.floor(minX) - pad)
  const y0 = Math.max(0, Math.floor(minY) - pad)
  const x1 = Math.min(imgW - 1, Math.ceil(maxX) + pad)
  const y1 = Math.min(imgH - 1, Math.ceil(maxY) + pad)
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  if (bw < 6 || bh < 6) return null

  // Downscale ROI to a crisp working grid (<= 320px longest side) for fast worker execution
  const maxGrid = 320
  const gridScale = Math.min(1, maxGrid / Math.max(bw, bh))
  const gw = Math.max(6, Math.round(bw * gridScale))
  const gh = Math.max(6, Math.round(bh * gridScale))
  const total = gw * gh

  const polyMask = rasterizePolygon(closedPoints, x0, y0, gridScale, gw, gh)
  let polyArea = 0
  for (let i = 0; i < total; i += 1) polyArea += polyMask[i]
  if (polyArea < 16) return null

  const rawStrokeRadius = Math.max(8, strokeWidth * 0.5)
  const strokeRadiusGrid = clamp(rawStrokeRadius * gridScale, 4, 34)
  const strokeBand = rasterizeStrokeBand(
    points,
    x0,
    y0,
    gridScale,
    gw,
    gh,
    strokeRadiusGrid,
  )

  // Sample RGB, currentAlpha, and aiAlpha onto the working grid
  const rgbRaw = new Float32Array(total * 3)
  const gCurA = new Float32Array(total)
  const gAiA = new Float32Array(total)
  for (let gy = 0; gy < gh; gy += 1) {
    const sy = clamp(y0 + Math.floor(gy / gridScale), 0, imgH - 1)
    const sRow = sy * imgW
    for (let gx = 0; gx < gw; gx += 1) {
      const sx = clamp(x0 + Math.floor(gx / gridScale), 0, imgW - 1)
      const sPx = sRow + sx
      const sIdx = sPx * 4
      const idx = gy * gw + gx
      rgbRaw[idx * 3] = rgba[sIdx]
      rgbRaw[idx * 3 + 1] = rgba[sIdx + 1]
      rgbRaw[idx * 3 + 2] = rgba[sIdx + 2]
      gCurA[idx] = currentAlpha[sPx] / 255
      gAiA[idx] = aiAlpha[sPx] / 255
    }
  }

  const rgbSmooth = smoothRgbGrid(rgbRaw, gw, gh)
  const gL = new Float32Array(total)
  const gA = new Float32Array(total)
  const gB = new Float32Array(total)
  for (let i = 0; i < total; i += 1) {
    const lab = rgbToLab(
      Math.round(rgbSmooth[i * 3]),
      Math.round(rgbSmooth[i * 3 + 1]),
      Math.round(rgbSmooth[i * 3 + 2]),
    )
    gL[i] = lab.L
    gA[i] = lab.a
    gB[i] = lab.b
  }

  // Sobel edge strength in CIE L*a*b* space (captures luminance + chroma boundaries)
  const grad = new Float32Array(total)
  for (let gy = 1; gy < gh - 1; gy += 1) {
    const row = gy * gw
    for (let gx = 1; gx < gw - 1; gx += 1) {
      const i = row + gx
      const gxL = gL[i + 1] - gL[i - 1]
      const gyL = gL[i + gw] - gL[i - gw]
      const gxA = gA[i + 1] - gA[i - 1]
      const gyA = gA[i + gw] - gA[i - gw]
      const gxB = gB[i + 1] - gB[i - 1]
      const gyB = gB[i + gw] - gB[i - gw]
      const mag = Math.sqrt(
        (gxL * gxL + gyL * gyL) * 0.45 +
          (gxA * gxA + gyA * gyA) * 1.1 +
          (gxB * gxB + gyB * gyB) * 1.1,
      )
      grad[i] = mag
    }
  }

  // Identify interior loop boundary (edges touching non-polygon pixels inside the image).
  // Image-frame edges (gx=0, gw-1, gy=0, gh-1) are NOT treated as adjacent kept objects!
  const interiorBorder = new Uint8Array(total)
  let interiorBorderCount = 0
  for (let gy = 0; gy < gh; gy += 1) {
    const imgY = y0 + Math.floor(gy / gridScale)
    for (let gx = 0; gx < gw; gx += 1) {
      const i = gy * gw + gx
      if (!polyMask[i]) continue
      const imgX = x0 + Math.floor(gx / gridScale)
      const touchesOutsideLeft = gx > 0 && !polyMask[i - 1] && imgX > 0
      const touchesOutsideRight = gx < gw - 1 && !polyMask[i + 1] && imgX < imgW - 1
      const touchesOutsideTop = gy > 0 && !polyMask[i - gw] && imgY > 0
      const touchesOutsideBottom = gy < gh - 1 && !polyMask[i + gw] && imgY < imgH - 1
      if (
        touchesOutsideLeft ||
        touchesOutsideRight ||
        touchesOutsideTop ||
        touchesOutsideBottom
      ) {
        interiorBorder[i] = 1
        interiorBorderCount += 1
      }
    }
  }

  // Distance inside the loop away from the interior loop boundary
  const distFromBorder = bfsDistance(interiorBorder, polyMask, gw, gh)

  // Track max interior depth so small loops still get a guaranteed remove core
  let maxDepth = 0
  for (let i = 0; i < total; i += 1) {
    if (polyMask[i] && distFromBorder[i] < 999999 && distFromBorder[i] > maxDepth) {
      maxDepth = distFromBorder[i]
    }
  }

  // Build Trimap: 0 = uncertain (evaluate with Geodesic + Color + AI + MRF), 1 = KEEP, 2 = REMOVE
  const normSens = clamp(sensitivity / 100, 0, 1)
  const snapBandDist = Math.max(4, Math.round(strokeRadiusGrid * (1.25 - normSens * 0.45)))

  const trimap = new Uint8Array(total)
  let keepSeedCount = 0
  let removeSeedCount = 0
  let keepOutsideAiCount = 0

  // First pass: check how strongly outside pixels belong to the currently kept object
  // AND detect whether we are refining an already-cutout image (has transparent bg pixels).
  let outsideCount = 0
  let outsideVisibleCount = 0
  let removedInsideCount = 0
  let removedOutsideCount = 0
  let visibleInsideCount = 0
  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i]) {
      outsideCount += 1
      if (gCurA[i] >= 0.45) outsideVisibleCount += 1
      if (gCurA[i] < 0.22) removedOutsideCount += 1
      if (gAiA[i] >= 0.65) keepOutsideAiCount += 1
    } else {
      if (gCurA[i] < 0.22) removedInsideCount += 1
      if (gCurA[i] >= 0.45) visibleInsideCount += 1
    }
  }

  const hasVisibleOutside = outsideVisibleCount >= 16
  const hasAiOutside = keepOutsideAiCount >= 16
  // Mode B (Refining an existing AI cutout): transparent background pixels already exist.
  // Any leftover visible pixels the user deliberately circles inside the loop are likely
  // AI mistakes (e.g., brown door sliver behind ear, cyan triangle beside hair), so do NOT
  // let the stale AI mask shield them! Instead, seed REMOVE from already-removed pixels.
  const isRefiningCutout = removedInsideCount >= 12 || removedOutsideCount >= 40

  // Check if any pixel inside the loop is strongly connected to high-confidence
  // outside AI foreground (ONLY used on full uncut photos where AI hasn't run yet).
  const aiConnected = new Uint8Array(total)
  if (!isRefiningCutout && hasAiOutside) {
    const q = new Int32Array(total)
    let h = 0
    let t = 0
    for (let i = 0; i < total; i += 1) {
      if (!polyMask[i] && gAiA[i] >= 0.72 && gCurA[i] >= 0.45) {
        aiConnected[i] = 1
        q[t++] = i
      }
    }
    while (h < t) {
      const u = q[h++]
      const ux = u % gw
      const uy = (u - ux) / gw
      const push = (v: number) => {
        if (aiConnected[v]) return
        // Tight color step prevents leaking from ear skin onto a warm brown door
        if (gAiA[v] < 0.80) return
        if (labDistance(gL[u], gA[u], gB[u], gL[v], gA[v], gB[v], 0.80) > 15) return
        aiConnected[v] = 1
        q[t++] = v
      }
      if (ux > 0) push(u - 1)
      if (ux < gw - 1) push(u + 1)
      if (uy > 0) push(u - gw)
      if (uy < gh - 1) push(u + gw)
    }
  }

  // Assign definite KEEP seeds outside the loop & definite REMOVE seeds inside
  const removeDepthThreshold =
    interiorBorderCount === 0
      ? 0
      : Math.max(2, Math.min(snapBandDist, Math.max(2, Math.floor(maxDepth * 0.55))))

  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i]) {
      // Outside the rough loop: visible kept pixels outside the brush ribbon are KEEP seeds
      if (!strokeBand[i] && (!hasVisibleOutside || gCurA[i] >= 0.55)) {
        trimap[i] = 1
        keepSeedCount += 1
      }
      continue
    }

    // Already-removed transparent pixels inside the loop are guaranteed background!
    // Seeding them as definite REMOVE lets the geodesic barrier match adjacent leftover
    // slivers (like brown door behind ear or cyan next to hair) directly to the true bg.
    if (isRefiningCutout && gCurA[i] < 0.22) {
      trimap[i] = 2
      removeSeedCount += 1
      continue
    }

    // On uncut photos only, softly protect strong AI-connected foreground subjects
    const isStrongKeepSubject =
      !isRefiningCutout && aiConnected[i] === 1 && gAiA[i] >= 0.88 && normSens <= 0.78

    if (interiorBorderCount === 0) {
      if (!isStrongKeepSubject) {
        trimap[i] = 2
        removeSeedCount += 1
      }
      continue
    }

    const d = distFromBorder[i]
    const inUncertainBand = strokeBand[i] === 1 || d <= removeDepthThreshold
    if (!inUncertainBand && !isStrongKeepSubject) {
      trimap[i] = 2
      removeSeedCount += 1
    }
  }

  // When refining an existing cutout where almost the whole circle sits on visible
  // leftover clutter touching already-removed bg outside the loop, allow the outer
  // already-removed pixels right along the ROI to act as REMOVE color/geodesic anchors.
  if (isRefiningCutout && removeSeedCount < 16 && removedOutsideCount >= 16) {
    for (let i = 0; i < total; i += 1) {
      if (!polyMask[i] && gCurA[i] < 0.15) {
        trimap[i] = 2
        removeSeedCount += 1
      }
    }
  }

  // Fallback if the loop is tiny and entirely covered by the stroke band:
  // force the deepest core pixels inside the loop to be definiteRemove seeds.
  if (removeSeedCount < 10 && polyArea > 20) {
    const coreCut = Math.max(1, Math.floor(maxDepth * 0.65))
    for (let i = 0; i < total; i += 1) {
      if (polyMask[i] && distFromBorder[i] >= coreCut && (isRefiningCutout || gAiA[i] < 0.92)) {
        trimap[i] = 2
        removeSeedCount += 1
      }
    }
  }

  // Also ensure we have at least some keep seeds outside if outside had visible area
  if (keepSeedCount < 12 && outsideCount >= 16) {
    for (let i = 0; i < total; i += 1) {
      if (!polyMask[i] && (!hasVisibleOutside || gCurA[i] >= 0.4)) {
        trimap[i] = 1
        keepSeedCount += 1
      }
    }
  }

  // If refining a loop that has almost no visible pixels left inside, just clean it out
  if (isRefiningCutout && visibleInsideCount < 8) {
    return null
  }

  // If there are NO adjacent kept pixels to protect (e.g. user circled floating clutter
  // in empty space or covered the whole image), cleanly remove the entire rough loop!
  if (keepSeedCount < 8 || removeSeedCount < 6) {
    const removeMask = new Uint8Array(bw * bh)
    let removedPixelCount = 0
    for (let y = 0; y < bh; y += 1) {
      const gy = clamp(Math.floor(y * gridScale), 0, gh - 1)
      for (let x = 0; x < bw; x += 1) {
        const gx = clamp(Math.floor(x * gridScale), 0, gw - 1)
        const v = polyMask[gy * gw + gx] ? 255 : 0
        removeMask[y * bw + x] = v
        if (v) removedPixelCount += 1
      }
    }
    return {
      x: x0,
      y: y0,
      width: bw,
      height: bh,
      removeMask,
      removedPixelCount,
      keptInsideLoopCount: 0,
    }
  }

  // Compute Geodesic Edge-Barrier distances from KEEP seeds and REMOVE seeds
  const activeMask = new Uint8Array(total)
  activeMask.fill(1)
  const edgeScale = 1.25 - normSens * 0.45 // lower sensitivity => stronger object edge walls
  const spatialCost = isRefiningCutout ? 0.25 : 0.35
  const geoKeep = computeGeodesicDistance(
    trimap,
    1,
    activeMask,
    gL,
    gA,
    gB,
    grad,
    gw,
    gh,
    edgeScale,
    spatialCost,
  )
  const geoRemove = computeGeodesicDistance(
    trimap,
    2,
    activeMask,
    gL,
    gA,
    gB,
    grad,
    gw,
    gh,
    edgeScale,
    spatialCost,
  )

  // Build multi-tone CIE L*a*b* color models for KEEP (outside object) & REMOVE (background)
  const keepIdx: number[] = []
  const remIdx: number[] = []
  const sampleStep = total > 45000 ? 2 : 1
  for (let gy = 0; gy < gh; gy += sampleStep) {
    for (let gx = 0; gx < gw; gx += sampleStep) {
      const i = gy * gw + gx
      if (trimap[i] === 1) {
        keepIdx.push(i)
      } else if (trimap[i] === 2 || (isRefiningCutout && !polyMask[i] && gCurA[i] < 0.15)) {
        // Also learn colors from adjacent already-removed bg pixels outside the loop
        remIdx.push(i)
      }
    }
  }

  const packLab = (indices: number[]) => {
    const sL = new Float32Array(indices.length)
    const sA = new Float32Array(indices.length)
    const sB = new Float32Array(indices.length)
    for (let k = 0; k < indices.length; k += 1) {
      const i = indices[k]
      sL[k] = gL[i]
      sA[k] = gA[i]
      sB[k] = gB[i]
    }
    return { sL, sA, sB }
  }

  const kp = packLab(keepIdx)
  const rm = packLab(remIdx)
  const keepClusters = buildLabClusters(kp.sL, kp.sA, kp.sB, keepIdx.length, 6)
  // More background clusters capture diverse clutter (cyan wall + brown door + metal frame + dark jacket)
  const removeClusters = buildLabClusters(
    rm.sL,
    rm.sA,
    rm.sB,
    remIdx.length,
    isRefiningCutout ? 8 : 6,
  )

  // Higher lightness weight keeps shadowed brown wood door distinct from bright peach ear skin
  const lightnessW = (isRefiningCutout ? 0.80 : 0.68) - normSens * 0.14
  // Positive sensitivity bias shifts borderline pixels toward REMOVE
  const sensBias = (normSens - 0.5) * 4.4

  const dataProb = new Float32Array(total)
  const prob = new Float32Array(total)

  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i]) {
      dataProb[i] = 0
      prob[i] = 0
      continue
    }
    if (trimap[i] === 2) {
      dataProb[i] = 0.99
      prob[i] = 0.99
      continue
    }

    // 1. Geodesic ratio term in [-1, 1] -> positive favors REMOVE
    const gK = geoKeep[i]
    const gR = geoRemove[i]
    const gSum = gK + gR
    const geoRatio = gSum > 1e-4 ? (gK - gR) / gSum : 0
    const geoScore = geoRatio * (isRefiningCutout ? 3.2 : 2.5)

    // 2. Multi-cluster CIE L*a*b* color affinity margin
    const dK = minClusterDist(gL[i], gA[i], gB[i], keepClusters, lightnessW)
    const dR = minClusterDist(gL[i], gA[i], gB[i], removeClusters, lightnessW)
    const colorMargin = clamp((dK - dR) / 8.5, -3.4, 3.4) * (isRefiningCutout ? 2.15 : 1.95)
    // Rescue distinct kept-object sub-parts (e.g., green shoe tabs on coral wall),
    // but only when NOT strongly matching the already-removed background!
    const distinctKeepBonus = dK < 13 && dR > 20 ? -clamp((dR - 20) / 14, 0, 2.2) : 0

    // 3. AI continuity prior: ONLY on uncut photos so leftover AI errors stay removable!
    const aiPrior = !isRefiningCutout && aiConnected[i] ? -(gAiA[i] - 0.45) * 3.0 : 0

    // 4. Slight preference inside the user's loop away from the boundary edge
    const depthNudge = distFromBorder[i] > strokeRadiusGrid ? 0.35 : isRefiningCutout ? 0.1 : -0.2

    const logit = geoScore + colorMargin + distinctKeepBonus + aiPrior + depthNudge + sensBias
    const p = 1 / (1 + Math.exp(-logit))
    dataProb[i] = p
    prob[i] = p
  }

  // Bilateral edge-weighted MRF relaxation (6 iterations)
  // Snaps the KEEP/REMOVE seam tightly onto crisp real image contours.
  const sigma = (isRefiningCutout ? 6.5 : 7.5) + normSens * 4.0
  const invTwoSigmaSq = 1 / (2 * sigma * sigma)
  const wRight = new Float32Array(total)
  const wDown = new Float32Array(total)
  for (let gy = 0; gy < gh; gy += 1) {
    const row = gy * gw
    for (let gx = 0; gx < gw; gx += 1) {
      const i = row + gx
      if (gx < gw - 1) {
        const d = labDistance(gL[i], gA[i], gB[i], gL[i + 1], gA[i + 1], gB[i + 1], 0.80)
        wRight[i] = Math.exp(-d * d * invTwoSigmaSq)
      }
      if (gy < gh - 1) {
        const d = labDistance(gL[i], gA[i], gB[i], gL[i + gw], gA[i + gw], gB[i + gw], 0.80)
        wDown[i] = Math.exp(-d * d * invTwoSigmaSq)
      }
    }
  }

  const nextProb = new Float32Array(total)
  for (let iter = 0; iter < 6; iter += 1) {
    for (let gy = 0; gy < gh; gy += 1) {
      const row = gy * gw
      for (let gx = 0; gx < gw; gx += 1) {
        const i = row + gx
        if (!polyMask[i]) {
          nextProb[i] = 0
          continue
        }
        if (trimap[i] === 2) {
          nextProb[i] = 1
          continue
        }
        let sumW = 0
        let sumP = 0
        if (gx > 0) {
          const w = wRight[i - 1]
          sumW += w
          sumP += w * prob[i - 1]
        }
        if (gx < gw - 1) {
          const w = wRight[i]
          sumW += w
          sumP += w * prob[i + 1]
        }
        if (gy > 0) {
          const w = wDown[i - gw]
          sumW += w
          sumP += w * prob[i - gw]
        }
        if (gy < gh - 1) {
          const w = wDown[i]
          sumW += w
          sumP += w * prob[i + gw]
        }
        const nMean = sumW > 0.001 ? sumP / sumW : prob[i]
        nextProb[i] = 0.34 * dataProb[i] + 0.66 * nMean
      }
    }
    prob.set(nextProb)
  }

  // Binary cleanup on working grid (kill tiny stray specks & pinholes)
  const labels = new Uint8Array(total)
  let keptInsideLoopGrid = 0
  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i]) continue
    if (prob[i] >= 0.5) labels[i] = 1
    else keptInsideLoopGrid += 1
  }
  cleanupRemoveMask(labels, polyMask, gw, gh, polyArea)

  // Combine cleaned mask with soft boundary confidence strictly inside polyMask
  const refinedGrid = new Float32Array(total)
  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i]) continue
    refinedGrid[i] = labels[i] ? Math.max(0.7, prob[i]) : Math.min(0.3, prob[i])
  }

  // Upsample back to ROI pixel dimensions [bw × bh] with bilinear interpolation
  const roiProb = new Float32Array(bw * bh)
  const roiGray = new Float32Array(bw * bh)
  const roiPoly = new Float32Array(bw * bh)

  for (let y = 0; y < bh; y += 1) {
    const sy = clamp(y0 + y, 0, imgH - 1)
    const fy = (y / Math.max(1, bh - 1)) * (gh - 1)
    const gy0 = Math.floor(fy)
    const gy1 = Math.min(gh - 1, gy0 + 1)
    const ty = fy - gy0
    const sRow = sy * imgW
    const dRow = y * bw

    for (let x = 0; x < bw; x += 1) {
      const sx = clamp(x0 + x, 0, imgW - 1)
      const fx = (x / Math.max(1, bw - 1)) * (gw - 1)
      const gx0 = Math.floor(fx)
      const gx1 = Math.min(gw - 1, gx0 + 1)
      const tx = fx - gx0

      const i00 = gy0 * gw + gx0
      const i10 = gy0 * gw + gx1
      const i01 = gy1 * gw + gx0
      const i11 = gy1 * gw + gx1

      const pTop = refinedGrid[i00] + (refinedGrid[i10] - refinedGrid[i00]) * tx
      const pBot = refinedGrid[i01] + (refinedGrid[i11] - refinedGrid[i01]) * tx
      roiProb[dRow + x] = pTop + (pBot - pTop) * ty

      const mTop = polyMask[i00] + (polyMask[i10] - polyMask[i00]) * tx
      const mBot = polyMask[i01] + (polyMask[i11] - polyMask[i01]) * tx
      roiPoly[dRow + x] = mTop + (mBot - mTop) * ty

      const sIdx = (sRow + sx) * 4
      roiGray[dRow + x] =
        (0.299 * rgba[sIdx] + 0.587 * rgba[sIdx + 1] + 0.114 * rgba[sIdx + 2]) / 255
    }
  }

  // Fast Guided Filter at ROI resolution snaps edges sharply onto hair/ear/fur detail
  const guided = guidedFilterAlpha(roiGray, roiProb, bw, bh, 3, 0.008)

  const removeMask = new Uint8Array(bw * bh)
  let removedPixelCount = 0
  let keptInsideLoopCount = 0

  for (let i = 0; i < bw * bh; i += 1) {
    if (roiPoly[i] <= 0.15) {
      removeMask[i] = 0
      continue
    }
    const polySoft = clamp((roiPoly[i] - 0.15) / 0.55, 0, 1)
    // Crisp smoothstep around 0.5 keeps flat interiors solid and 2-3px edges anti-aliased
    const t = clamp((guided[i] - 0.34) / 0.32, 0, 1)
    const smooth = t * t * (3 - 2 * t)
    const alpha = Math.round(smooth * polySoft * 255)
    removeMask[i] = alpha
    if (alpha >= 128) removedPixelCount += 1
    else if (roiPoly[i] >= 0.5) keptInsideLoopCount += 1
  }

  // If guided filter accidentally dropped count to zero, fall back cleanly
  if (removedPixelCount === 0 && keptInsideLoopGrid === 0) {
    return null
  }

  return {
    x: x0,
    y: y0,
    width: bw,
    height: bh,
    removeMask,
    removedPixelCount,
    keptInsideLoopCount,
  }
}
