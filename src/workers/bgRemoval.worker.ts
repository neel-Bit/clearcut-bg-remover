import { preload, segmentForeground, type Config } from '@imgly/background-removal'
import type {
  InferenceEngine,
  WorkerRequest,
  WorkerResponse,
} from '../types/worker'

interface WorkerGlobalLike {
  postMessage(message: WorkerResponse): void
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<WorkerRequest>) => void,
  ): void
  crossOriginIsolated?: boolean
}

const ctx = self as unknown as WorkerGlobalLike

let activeJobId = 0
let downloadTracker = new Map<string, { current: number; total: number }>()
let hasCompletedDownload = false
let lastEmitTime = 0
let preferredEngine: InferenceEngine | null = null
let gpuFailed = false

function post(message: WorkerResponse): void {
  ctx.postMessage(message)
}

async function detectWebGpuSupport(): Promise<boolean> {
  if (gpuFailed) return false
  try {
    const nav = navigator as Navigator & {
      gpu?: { requestAdapter?: () => Promise<unknown | null> }
    }
    if (!nav.gpu?.requestAdapter) return false
    const adapter = await nav.gpu.requestAdapter()
    return Boolean(adapter)
  } catch {
    return false
  }
}

function handleProgress(key: string, current: number, total: number): void {
  const jobId = activeJobId
  if (!jobId) return

  if (key.startsWith('fetch:')) {
    downloadTracker.set(key, {
      current: Math.max(0, current),
      total: Math.max(0, total),
    })

    let loadedBytes = 0
    let totalBytes = 0
    for (const entry of downloadTracker.values()) {
      loadedBytes += entry.current
      totalBytes += entry.total
    }

    const now = performance.now()
    const isComplete = totalBytes > 0 && loadedBytes >= totalBytes
    if (!isComplete && now - lastEmitTime < 50) return
    lastEmitTime = now

    const percent =
      totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : null

    if (isComplete) {
      hasCompletedDownload = true
    }

    post({
      type: 'progress',
      id: jobId,
      stage: 'downloading',
      percent,
      detail:
        totalBytes > 0
          ? `${(loadedBytes / (1024 * 1024)).toFixed(1)} MB of ${(totalBytes / (1024 * 1024)).toFixed(1)} MB`
          : 'Fetching AI model files…',
      loadedBytes,
      totalBytes,
      crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
      engine: preferredEngine ?? undefined,
    })
  }
}

// Keep stable config objects so @imgly/background-removal memoizes the loaded
// ONNX inference session across consecutive images (via JSON.stringify key).
const gpuConfig: Config = {
  model: 'isnet_fp16',
  device: 'gpu',
  proxyToWorker: false,
  rescale: true,
  output: {
    format: 'image/png',
    quality: 1,
  },
  progress: handleProgress,
}

const cpuConfig: Config = {
  model: 'isnet_fp16',
  device: 'cpu',
  proxyToWorker: false,
  rescale: true,
  output: {
    format: 'image/png',
    quality: 1,
  },
  progress: handleProgress,
}

async function resolveEngine(): Promise<InferenceEngine> {
  if (preferredEngine === 'webgpu' && !gpuFailed) return 'webgpu'
  if (preferredEngine === 'wasm') return 'wasm'
  const canUseGpu = await detectWebGpuSupport()
  preferredEngine = canUseGpu ? 'webgpu' : 'wasm'
  return preferredEngine
}

async function runSegmentation(
  imageBlob: Blob,
): Promise<{ maskBlob: Blob; engine: InferenceEngine }> {
  const engine = await resolveEngine()
  const config = engine === 'webgpu' ? gpuConfig : cpuConfig

  try {
    const maskBlob = await segmentForeground(imageBlob, config)
    return { maskBlob, engine }
  } catch (err) {
    // Gracefully fall back from WebGPU to multi-threaded WASM CPU
    if (engine === 'webgpu') {
      gpuFailed = true
      preferredEngine = 'wasm'
      const maskBlob = await segmentForeground(imageBlob, cpuConfig)
      return { maskBlob, engine: 'wasm' }
    }
    throw err
  }
}

let preloadPromise: Promise<void> | null = null

function startPreload(): Promise<void> {
  if (preloadPromise) return preloadPromise
  preloadPromise = (async () => {
    const engine = await resolveEngine()
    try {
      await preload(engine === 'webgpu' ? gpuConfig : cpuConfig)
      hasCompletedDownload = true
    } catch {
      if (engine === 'webgpu') {
        gpuFailed = true
        preferredEngine = 'wasm'
        try {
          await preload(cpuConfig)
          hasCompletedDownload = true
        } catch {
          // Silent — real errors will surface if the user starts processing offline
        }
      }
    }
  })()
  return preloadPromise
}

ctx.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  const data = event.data
  if (!data) return

  if (data.type === 'preload') {
    await startPreload()
    return
  }

  if (data.type !== 'process') return

  const jobId = data.id
  activeJobId = jobId
  downloadTracker = new Map()
  lastEmitTime = 0

  const startTime = performance.now()
  const engine = await resolveEngine()

  post({
    type: 'progress',
    id: jobId,
    stage: hasCompletedDownload ? 'processing' : 'downloading',
    percent: hasCompletedDownload ? 15 : null,
    detail: hasCompletedDownload
      ? engine === 'webgpu'
        ? 'Preparing image for GPU…'
        : 'Preparing your image…'
      : 'Connecting to AI model cache…',
    crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
    engine,
  })

  try {
    // If a silent background preload is still running, wait for it so we
    // reuse its cached session instead of duplicating model downloads.
    if (preloadPromise && !hasCompletedDownload) {
      await preloadPromise
    }

    if (activeJobId !== jobId) return

    post({
      type: 'progress',
      id: jobId,
      stage: 'processing',
      percent: 42,
      detail:
        engine === 'webgpu'
          ? 'Finding subject edges with WebGPU…'
          : 'Finding subject edges…',
      crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
      engine,
    })

    const { maskBlob, engine: usedEngine } = await runSegmentation(data.imageBlob)
    if (activeJobId !== jobId) return

    post({
      type: 'progress',
      id: jobId,
      stage: 'processing',
      percent: 92,
      detail: 'Finalizing full-resolution cutout…',
      crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
      engine: usedEngine,
    })

    hasCompletedDownload = true

    post({
      type: 'result',
      id: jobId,
      maskBlob,
      durationMs: Math.round(performance.now() - startTime),
      crossOriginIsolated: Boolean(ctx.crossOriginIsolated),
      engine: usedEngine,
    })
  } catch (err) {
    if (activeJobId !== jobId) return
    const rawMessage = err instanceof Error ? err.message : String(err)
    let friendly = 'Something went wrong while removing the background. Please try another image.'
    if (/fetch|network|failed to load|resource/i.test(rawMessage)) {
      friendly =
        'Could not download the AI model. Check your internet connection and click Try again.'
    } else if (/decode|image|format|canvas/i.test(rawMessage)) {
      friendly =
        'This file could not be read as an image. Please try a standard PNG, JPG, or WebP photo.'
    }
    post({
      type: 'error',
      id: jobId,
      message: friendly,
    })
  }
})
