/**
 * Perceptual, lighting-tolerant edge-aware segmentation engine for Clearcut.
 *
 * Replaces fragile single-RGB flood fills with:
 *   1. CIE L*a*b* color space (de-weights lightness so shaded & sunlit skin or
 *      foliage stay grouped together without swiss-cheese holes).
 *   2. Fast 3×3 Gaussian pre-filtering (ignores JPEG noise, pores & stubble).
 *   3. Multi-cluster Inside vs. Outside color models (GrabCut-inspired): learns
 *      all tones inside the user's rough loop vs. the ring just outside it.
 *   4. Edge-weighted spatial MRF relaxation + morphological hole/speckle cleanup
 *      so boundaries snap cleanly onto real visual edges.
 *   5. Connected center-seeded L*a*b* flood for Smart Brush strokes so a brush
 *      straddling an object edge never leaks onto the opposite side.
 */

export interface Point {
  x: number
  y: number
}

export interface LabColor {
  L: number
  a: number
  b: number
}

interface LabCluster {
  L: number
  a: number
  b: number
  weight: number
}

// Fast sRGB [0..255] -> linear lookup table
const SRGB_TO_LINEAR = new Float32Array(256)
for (let i = 0; i < 256; i += 1) {
  const c = i / 255
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function labF(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116
}

export function rgbToLab(r: number, g: number, b: number): LabColor {
  const rl = SRGB_TO_LINEAR[r & 255]
  const gl = SRGB_TO_LINEAR[g & 255]
  const bl = SRGB_TO_LINEAR[b & 255]

  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883

  const fx = labF(x)
  const fy = labF(y)
  const fz = labF(z)

  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  }
}

/**
 * Perceptual Lab distance that intentionally de-weights lightness (L*)
 * relative to chroma (a*, b*) so shadows and highlights on the same face,
 * garment, lawn, or forest stay united.
 */
export function labDistance(
  l1: number,
  a1: number,
  b1: number,
  l2: number,
  a2: number,
  b2: number,
  lightnessWeight = 0.55,
): number {
  const dL = (l1 - l2) * lightnessWeight
  const da = a1 - a2
  const db = b1 - b2
  return Math.sqrt(dL * dL + da * da + db * db)
}

/**
 * Lightweight deterministic k-means++ color clustering in L*a*b* space.
 * Captures multi-tone regions (sunlit + shadowed cheek, deep + bright foliage).
 */
function buildLabClusters(
  samplesL: Float32Array,
  samplesA: Float32Array,
  samplesB: Float32Array,
  count: number,
  maxK = 5,
): LabCluster[] {
  if (count === 0) return []
  const k = Math.min(maxK, Math.max(1, Math.floor(count / 24)))
  if (k === 1) {
    let sL = 0
    let sA = 0
    let sB = 0
    for (let i = 0; i < count; i += 1) {
      sL += samplesL[i]
      sA += samplesA[i]
      sB += samplesB[i]
    }
    return [{ L: sL / count, a: sA / count, b: sB / count, weight: 1 }]
  }

  // Spread initial centroids deterministically using farthest-point seeding
  const centersL = new Float32Array(k)
  const centersA = new Float32Array(k)
  const centersB = new Float32Array(k)
  centersL[0] = samplesL[Math.floor(count / 2)]
  centersA[0] = samplesA[Math.floor(count / 2)]
  centersB[0] = samplesB[Math.floor(count / 2)]

  const minDist = new Float32Array(count)
  minDist.fill(Infinity)

  for (let c = 1; c < k; c += 1) {
    let bestIdx = 0
    let bestD = -1
    for (let i = 0; i < count; i += 1) {
      const d = labDistance(
        samplesL[i],
        samplesA[i],
        samplesB[i],
        centersL[c - 1],
        centersA[c - 1],
        centersB[c - 1],
        0.75,
      )
      if (d < minDist[i]) minDist[i] = d
      if (minDist[i] > bestD) {
        bestD = minDist[i]
        bestIdx = i
      }
    }
    centersL[c] = samplesL[bestIdx]
    centersA[c] = samplesA[bestIdx]
    centersB[c] = samplesB[bestIdx]
  }

  // 5 crisp Lloyd iterations are plenty for visual color modeling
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
      let bestD = Infinity
      for (let c = 0; c < k; c += 1) {
        const d = labDistance(
          samplesL[i],
          samplesA[i],
          samplesB[i],
          centersL[c],
          centersA[c],
          centersB[c],
          0.75,
        )
        if (d < bestD) {
          bestD = d
          bestC = c
        }
      }
      sumL[bestC] += samplesL[i]
      sumA[bestC] += samplesA[i]
      sumB[bestC] += samplesB[i]
      counts[bestC] += 1
    }

    for (let c = 0; c < k; c += 1) {
      if (counts[c] > 0) {
        centersL[c] = sumL[c] / counts[c]
        centersA[c] = sumA[c] / counts[c]
        centersB[c] = sumB[c] / counts[c]
      }
    }
  }

  const clusters: LabCluster[] = []
  for (let c = 0; c < k; c += 1) {
    if (counts[c] > 0) {
      clusters.push({
        L: centersL[c],
        a: centersA[c],
        b: centersB[c],
        weight: counts[c] / count,
      })
    }
  }
  return clusters
}

function minDistToClusters(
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
 * Separable 3-tap [1, 2, 1] / 4 blur in RGB space to suppress JPEG noise,
 * skin pores, stubble, and tiny grass flecks before edge computation.
 */
function smoothRgbGrid(src: Float32Array, width: number, height: number): Float32Array {
  const temp = new Float32Array(src.length)
  const out = new Float32Array(src.length)

  // Horizontal pass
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

  // Vertical pass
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
 * Removes tiny disconnected speckles and fills enclosed holes inside the
 * selected mask so results look like crisp, studio-grade cutouts instead of
 * swiss-cheese textures.
 */
function cleanupBinaryMask(
  labels: Uint8Array,
  polyMask: Uint8Array,
  width: number,
  height: number,
  polyArea: number,
): void {
  const total = width * height
  const visited = new Uint8Array(total)
  const queue = new Int32Array(total)
  const minKeepIsland = Math.max(12, Math.floor(polyArea * 0.008))
  const maxFillHole = Math.max(18, Math.floor(polyArea * 0.055))

  // Pass 1: Remove tiny stray selected specks inside the polygon
  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i] || !labels[i] || visited[i]) continue
    let head = 0
    let tail = 0
    queue[tail++] = i
    visited[i] = 1
    while (head < tail) {
      const cur = queue[head++]
      const x = cur % width
      const y = (cur - x) / width
      if (x > 0 && polyMask[cur - 1] && labels[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1
        queue[tail++] = cur - 1
      }
      if (x < width - 1 && polyMask[cur + 1] && labels[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1
        queue[tail++] = cur + 1
      }
      if (y > 0 && polyMask[cur - width] && labels[cur - width] && !visited[cur - width]) {
        visited[cur - width] = 1
        queue[tail++] = cur - width
      }
      if (
        y < height - 1 &&
        polyMask[cur + width] &&
        labels[cur + width] &&
        !visited[cur + width]
      ) {
        visited[cur + width] = 1
        queue[tail++] = cur + width
      }
    }
    if (tail < minKeepIsland) {
      for (let j = 0; j < tail; j += 1) {
        labels[queue[j]] = 0
      }
    }
  }

  // Pass 2: Fill interior unselected holes completely surrounded by selected pixels
  visited.fill(0)
  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i] || labels[i] || visited[i]) continue
    let head = 0
    let tail = 0
    let touchesBoundary = false
    queue[tail++] = i
    visited[i] = 1
    while (head < tail) {
      const cur = queue[head++]
      const x = cur % width
      const y = (cur - x) / width
      if (
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1 ||
        !polyMask[cur - 1] ||
        !polyMask[cur + 1] ||
        !polyMask[cur - width] ||
        !polyMask[cur + width]
      ) {
        touchesBoundary = true
      }
      if (x > 0 && polyMask[cur - 1] && !labels[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1
        queue[tail++] = cur - 1
      }
      if (x < width - 1 && polyMask[cur + 1] && !labels[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1
        queue[tail++] = cur + 1
      }
      if (y > 0 && polyMask[cur - width] && !labels[cur - width] && !visited[cur - width]) {
        visited[cur - width] = 1
        queue[tail++] = cur - width
      }
      if (
        y < height - 1 &&
        polyMask[cur + width] &&
        !labels[cur + width] &&
        !visited[cur + width]
      ) {
        visited[cur + width] = 1
        queue[tail++] = cur + width
      }
    }
    if (!touchesBoundary && tail <= maxFillHole) {
      for (let j = 0; j < tail; j += 1) {
        labels[queue[j]] = 1
      }
    }
  }
}

/**
 * Computes a smooth, edge-snapped selection canvas for a rough Lasso loop
 * using GrabCut-inspired Inside-vs-Outside CIE L*a*b* clustering + bilateral
 * MRF spatial relaxation + hole cleanup.
 */
export function computeSmartLassoSelection(options: {
  source: ImageData
  points: Point[]
  tolerance: number // 8..60 (user slider: lower = stricter edges, higher = broader fill)
  softness: number // 0..1
}): { canvas: HTMLCanvasElement; x: number; y: number; width: number; height: number } | null {
  const { source, points, tolerance, softness } = options
  if (points.length < 3) return null

  const imgW = source.width
  const imgH = source.height

  // Bounding box around polygon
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

  const rawW = Math.max(1, Math.ceil(maxX) - Math.floor(minX) + 1)
  const rawH = Math.max(1, Math.ceil(maxY) - Math.floor(minY) + 1)

  // Include an outer context ring around the rough loop so we can compare
  // what is INSIDE vs. what is OUTSIDE (grass, dog fur, wall, clothing).
  const ringPad = Math.max(14, Math.min(48, Math.round(Math.max(rawW, rawH) * 0.14)))
  const x0 = Math.max(0, Math.floor(minX) - ringPad)
  const y0 = Math.max(0, Math.floor(minY) - ringPad)
  const x1 = Math.min(imgW - 1, Math.ceil(maxX) + ringPad)
  const y1 = Math.min(imgH - 1, Math.ceil(maxY) + ringPad)
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  if (bw < 6 || bh < 6) return null

  // Downscale ROI to a crisp, fast working grid (<= 240px longest side)
  const maxGrid = 240
  const gridScale = Math.min(1, maxGrid / Math.max(bw, bh))
  const gw = Math.max(6, Math.round(bw * gridScale))
  const gh = Math.max(6, Math.round(bh * gridScale))
  const total = gw * gh

  // Rasterize the user's closed polygon onto the working grid
  const polyCanvas = document.createElement('canvas')
  polyCanvas.width = gw
  polyCanvas.height = gh
  const polyCtx = polyCanvas.getContext('2d', { willReadFrequently: true })
  if (!polyCtx) return null
  polyCtx.fillStyle = '#ffffff'
  polyCtx.beginPath()
  polyCtx.moveTo((points[0].x - x0) * gridScale, (points[0].y - y0) * gridScale)
  for (let i = 1; i < points.length; i += 1) {
    polyCtx.lineTo((points[i].x - x0) * gridScale, (points[i].y - y0) * gridScale)
  }
  polyCtx.closePath()
  polyCtx.fill()

  const polyPx = polyCtx.getImageData(0, 0, gw, gh).data
  const polyMask = new Uint8Array(total)
  let polyArea = 0
  for (let i = 0; i < total; i += 1) {
    if (polyPx[i * 4 + 3] >= 128) {
      polyMask[i] = 1
      polyArea += 1
    }
  }
  if (polyArea < 16) return null

  // Sample & lightly blur the ROI RGB pixels into the working grid
  const rgbRaw = new Float32Array(total * 3)
  const sd = source.data
  for (let gy = 0; gy < gh; gy += 1) {
    const sy = Math.min(imgH - 1, Math.max(0, y0 + Math.floor(gy / gridScale)))
    const sRow = sy * imgW
    for (let gx = 0; gx < gw; gx += 1) {
      const sx = Math.min(imgW - 1, Math.max(0, x0 + Math.floor(gx / gridScale)))
      const sIdx = (sRow + sx) * 4
      const gIdx = (gy * gw + gx) * 3
      rgbRaw[gIdx] = sd[sIdx]
      rgbRaw[gIdx + 1] = sd[sIdx + 1]
      rgbRaw[gIdx + 2] = sd[sIdx + 2]
    }
  }
  const rgbSmooth = smoothRgbGrid(rgbRaw, gw, gh)

  // Convert entire grid to CIE L*a*b*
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

  // Gather INSIDE core samples and OUTSIDE context ring samples (strided for speed)
  const step = total > 24000 ? 2 : 1
  const inIdx: number[] = []
  const outIdx: number[] = []
  for (let gy = 0; gy < gh; gy += step) {
    for (let gx = 0; gx < gw; gx += step) {
      const idx = gy * gw + gx
      if (polyMask[idx]) {
        inIdx.push(idx)
      } else {
        outIdx.push(idx)
      }
    }
  }

  // If the polygon covers almost the entire image (no outside ring to learn from),
  // return the clean solid polygon so the user's explicit selection always succeeds.
  if (outIdx.length < 24 || inIdx.length < 16) {
    return buildSolidFallback(x0, y0, bw, bh, points, softness)
  }

  const inL = new Float32Array(inIdx.length)
  const inA = new Float32Array(inIdx.length)
  const inB = new Float32Array(inIdx.length)
  for (let i = 0; i < inIdx.length; i += 1) {
    const p = inIdx[i]
    inL[i] = gL[p]
    inA[i] = gA[p]
    inB[i] = gB[p]
  }

  const outL = new Float32Array(outIdx.length)
  const outA = new Float32Array(outIdx.length)
  const outB = new Float32Array(outIdx.length)
  for (let i = 0; i < outIdx.length; i += 1) {
    const p = outIdx[i]
    outL[i] = gL[p]
    outA[i] = gA[p]
    outB[i] = gB[p]
  }

  // Build multi-tone color models (5 clusters each) for both inside and outside
  const fgClusters = buildLabClusters(inL, inA, inB, inIdx.length, 5)
  const bgClusters = buildLabClusters(outL, outA, outB, outIdx.length, 5)

  // Sensitivity mapping from user Tol slider (8..60):
  // - Higher Tol = stronger preference to keep the entire inside region together
  //   (lower lightness weight, bigger positive bias).
  // - Lower Tol = stricter separation along color & edge boundaries.
  const normTol = Math.max(0, Math.min(1, (tolerance - 8) / 52))
  const lightnessWeight = 0.72 - normTol * 0.34 // 0.72 (strict) -> 0.38 (lighting-tolerant)
  const bias = (normTol - 0.35) * 14 // subtle bias so higher Tol fills more solidly

  // Compute initial per-pixel affinity margin: positive => belongs to target region
  const dataTerm = new Float32Array(total)
  const prob = new Float32Array(total)
  let fgAvgMargin = 0
  let fgCount = 0

  for (let i = 0; i < total; i += 1) {
    if (!polyMask[i]) {
      dataTerm[i] = -30
      prob[i] = 0
      continue
    }
    const dIn = minDistToClusters(gL[i], gA[i], gB[i], fgClusters, lightnessWeight)
    const dOut = minDistToClusters(gL[i], gA[i], gB[i], bgClusters, lightnessWeight)
    const margin = dOut - dIn + bias
    dataTerm[i] = margin
    prob[i] = 1 / (1 + Math.exp(-margin / 4.5))
    fgAvgMargin += dOut - dIn
    fgCount += 1
  }

  // Crucial safeguard: if the inside region and outside ring are virtually the
  // SAME color (e.g., user circled inside a uniform cheek or wall), don't punch
  // random speckled holes — fill the user's explicit polygon cleanly!
  if (fgCount > 0 && fgAvgMargin / fgCount < 1.2) {
    return buildSolidFallback(x0, y0, bw, bh, points, softness)
  }

  // Precompute pairwise bilateral edge weights for 4-connected neighbors
  // Stronger color jumps => near-zero weight => boundary snaps sharply onto real edges!
  const sigma = 6.5 + normTol * 9
  const invTwoSigmaSq = 1 / (2 * sigma * sigma)
  const wRight = new Float32Array(total)
  const wDown = new Float32Array(total)
  for (let gy = 0; gy < gh; gy += 1) {
    const row = gy * gw
    for (let gx = 0; gx < gw; gx += 1) {
      const i = row + gx
      if (gx < gw - 1) {
        const d = labDistance(
          gL[i],
          gA[i],
          gB[i],
          gL[i + 1],
          gA[i + 1],
          gB[i + 1],
          0.7,
        )
        wRight[i] = Math.exp(-d * d * invTwoSigmaSq)
      }
      if (gy < gh - 1) {
        const d = labDistance(
          gL[i],
          gA[i],
          gB[i],
          gL[i + gw],
          gA[i + gw],
          gB[i + gw],
          0.7,
        )
        wDown[i] = Math.exp(-d * d * invTwoSigmaSq)
      }
    }
  }

  // 5 iterations of bilateral MRF relaxation (mini-GrabCut energy smoothing)
  // Unites gradients & noisy regions while locking crisply onto strong visual edges.
  const nextProb = new Float32Array(total)
  const smoothStrength = 0.68
  const dataStrength = 1 - smoothStrength

  for (let iter = 0; iter < 5; iter += 1) {
    for (let gy = 0; gy < gh; gy += 1) {
      const row = gy * gw
      for (let gx = 0; gx < gw; gx += 1) {
        const i = row + gx
        if (!polyMask[i]) {
          nextProb[i] = 0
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
        const neighborMean = sumW > 0.001 ? sumP / sumW : prob[i]
        const dataP = 1 / (1 + Math.exp(-dataTerm[i] / 5.5))
        nextProb[i] = dataStrength * dataP + smoothStrength * neighborMean
      }
    }
    prob.set(nextProb)
  }

  // Threshold & run connected-component speckle + hole cleanup
  const labels = new Uint8Array(total)
  let selectedCount = 0
  for (let i = 0; i < total; i += 1) {
    if (polyMask[i] && prob[i] >= 0.48) {
      labels[i] = 1
      selectedCount += 1
    }
  }

  // If almost nothing passed threshold, gracefully return the polygon fill
  if (selectedCount < 8) {
    return buildSolidFallback(x0, y0, bw, bh, points, softness)
  }

  cleanupBinaryMask(labels, polyMask, gw, gh, polyArea)

  // Rasterize smooth alpha back into ROI bbox resolution
  const gridCanvas = document.createElement('canvas')
  gridCanvas.width = gw
  gridCanvas.height = gh
  const gridCtx = gridCanvas.getContext('2d')
  if (!gridCtx) return null
  const gridImg = gridCtx.createImageData(gw, gh)
  const gd = gridImg.data
  for (let i = 0; i < total; i += 1) {
    if (!labels[i]) continue
    const o = i * 4
    gd[o] = 255
    gd[o + 1] = 255
    gd[o + 2] = 255
    // Blend binary cleaned mask with soft boundary probabilities for anti-aliasing
    gd[o + 3] = Math.round(Math.min(255, Math.max(0, 180 + prob[i] * 75)))
  }
  gridCtx.putImageData(gridImg, 0, 0)

  const outCanvas = document.createElement('canvas')
  outCanvas.width = bw
  outCanvas.height = bh
  const outCtx = outCanvas.getContext('2d')
  if (!outCtx) return null
  outCtx.imageSmoothingEnabled = true
  outCtx.imageSmoothingQuality = 'high'
  const blurPx = Math.max(0.75, softness * 3.5)
  if ('filter' in outCtx) {
    outCtx.filter = `blur(${blurPx.toFixed(1)}px)`
  }
  outCtx.drawImage(gridCanvas, 0, 0, bw, bh)

  return { canvas: outCanvas, x: x0, y: y0, width: bw, height: bh }
}

function buildSolidFallback(
  x0: number,
  y0: number,
  bw: number,
  bh: number,
  points: Point[],
  softness: number,
): { canvas: HTMLCanvasElement; x: number; y: number; width: number; height: number } | null {
  const outCanvas = document.createElement('canvas')
  outCanvas.width = bw
  outCanvas.height = bh
  const outCtx = outCanvas.getContext('2d')
  if (!outCtx) return null
  const blurPx = softness > 0.02 ? Math.max(0.5, softness * 5) : 0
  if (blurPx > 0.25 && 'filter' in outCtx) {
    outCtx.filter = `blur(${blurPx.toFixed(1)}px)`
  }
  outCtx.fillStyle = '#ffffff'
  outCtx.beginPath()
  outCtx.moveTo(points[0].x - x0, points[0].y - y0)
  for (let i = 1; i < points.length; i += 1) {
    outCtx.lineTo(points[i].x - x0, points[i].y - y0)
  }
  outCtx.closePath()
  outCtx.fill()
  return { canvas: outCanvas, x: x0, y: y0, width: bw, height: bh }
}

/**
 * Connected center-seeded L*a*b* flood inside a brush circle.
 * Unlike a flat pixel color check, this cannot jump across a dog's ear or
 * horizon edge to paint disconnected pixels on the opposite side, AND it
 * tolerates natural shadows/highlights smoothly.
 */
export function paintConnectedSmartDab(options: {
  ctx: CanvasRenderingContext2D
  source: ImageData
  seedLab: LabColor
  x: number
  y: number
  radius: number
  softness: number
  tolerance: number // 8..60
  mode: 'restore' | 'erase'
}): void {
  const { ctx, source, seedLab, x, y, radius, softness, tolerance, mode } = options
  const width = source.width
  const height = source.height
  const r = Math.max(2, radius)

  const x0 = Math.max(0, Math.floor(x - r))
  const y0 = Math.max(0, Math.floor(y - r))
  const x1 = Math.min(width - 1, Math.ceil(x + r))
  const y1 = Math.min(height - 1, Math.ceil(y + r))
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  if (bw <= 0 || bh <= 0) return

  const total = bw * bh
  const sd = source.data
  const pL = new Float32Array(total)
  const pA = new Float32Array(total)
  const pB = new Float32Array(total)
  const inCircle = new Uint8Array(total)

  for (let ly = 0; ly < bh; ly += 1) {
    const py = y0 + ly
    const dy = py - y
    const dy2 = dy * dy
    const row = ly * bw
    const sRow = py * width
    for (let lx = 0; lx < bw; lx += 1) {
      const px = x0 + lx
      const dx = px - x
      if (dx * dx + dy2 > r * r) continue
      const idx = row + lx
      inCircle[idx] = 1
      const sIdx = (sRow + px) * 4
      const lab = rgbToLab(sd[sIdx], sd[sIdx + 1], sd[sIdx + 2])
      pL[idx] = lab.L
      pA[idx] = lab.a
      pB[idx] = lab.b
    }
  }

  // Tolerance scaled cleanly for CIE L*a*b* with lighting invariance
  const normTol = Math.max(0, Math.min(1, (tolerance - 8) / 52))
  const lightnessWeight = 0.58 - normTol * 0.25
  const globalTol = 8 + tolerance * 0.58
  const stepTol = 5.5 + tolerance * 0.34

  // Connected BFS starting from the center point under the cursor
  const cx = Math.min(bw - 1, Math.max(0, Math.round(x - x0)))
  const cy = Math.min(bh - 1, Math.max(0, Math.round(y - y0)))
  const centerIdx = cy * bw + cx

  const visited = new Uint8Array(total)
  const queue = new Int32Array(total)
  let qHead = 0
  let qTail = 0

  if (inCircle[centerIdx]) {
    visited[centerIdx] = 1
    queue[qTail++] = centerIdx
  }

  while (qHead < qTail) {
    const cur = queue[qHead++]
    const lx = cur % bw
    const ly = (cur - lx) / bw
    const cL = pL[cur]
    const cA = pA[cur]
    const cB = pB[cur]

    const checkNeighbor = (nx: number, ny: number) => {
      if (nx < 0 || nx >= bw || ny < 0 || ny >= bh) return
      const nIdx = ny * bw + nx
      if (visited[nIdx] || !inCircle[nIdx]) return
      const nL = pL[nIdx]
      const nA = pA[nIdx]
      const nB = pB[nIdx]
      if (labDistance(nL, nA, nB, cL, cA, cB, lightnessWeight) > stepTol) return
      if (labDistance(nL, nA, nB, seedLab.L, seedLab.a, seedLab.b, lightnessWeight) > globalTol) {
        return
      }
      visited[nIdx] = 1
      queue[qTail++] = nIdx
    }

    checkNeighbor(lx - 1, ly)
    checkNeighbor(lx + 1, ly)
    checkNeighbor(lx, ly - 1)
    checkNeighbor(lx, ly + 1)
  }

  if (qTail === 0) return

  const maskData = ctx.getImageData(x0, y0, bw, bh)
  const md = maskData.data
  const innerR = r * Math.max(0, 1 - softness)

  for (let ly = 0; ly < bh; ly += 1) {
    const dy = y0 + ly - y
    const dy2 = dy * dy
    const row = ly * bw
    for (let lx = 0; lx < bw; lx += 1) {
      const idx = row + lx
      if (!visited[idx]) continue
      const dx = x0 + lx - x
      const d = Math.sqrt(dx * dx + dy2)
      let radial = 1
      if (softness > 0.02 && d > innerR) {
        const t = Math.max(0, Math.min(1, (d - innerR) / Math.max(1e-5, r - innerR)))
        radial = 1 - t * t * (3 - 2 * t)
      }
      // Gentle color confidence blend near the boundary tolerance
      const cDist = labDistance(pL[idx], pA[idx], pB[idx], seedLab.L, seedLab.a, seedLab.b, lightnessWeight)
      let colorStrength = 1
      if (cDist > globalTol * 0.72) {
        const t = Math.max(
          0,
          Math.min(1, (cDist - globalTol * 0.72) / Math.max(1e-5, globalTol * 0.28)),
        )
        colorStrength = 1 - t * t * (3 - 2 * t)
      }
      const strength = radial * colorStrength
      if (strength <= 0.005) continue

      const mIdx = idx * 4
      const oldA = md[mIdx + 3]
      md[mIdx] = 255
      md[mIdx + 1] = 255
      md[mIdx + 2] = 255
      if (mode === 'restore') {
        md[mIdx + 3] = Math.max(oldA, Math.round(oldA + (255 - oldA) * strength))
      } else {
        md[mIdx + 3] = Math.round(oldA * (1 - strength))
      }
    }
  }

  ctx.putImageData(maskData, x0, y0)
}
