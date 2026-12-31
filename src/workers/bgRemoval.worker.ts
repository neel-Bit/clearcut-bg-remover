import { removeBackground, type Config } from '@imgly/background-removal'
import type { WorkerProcessRequest, WorkerResponse } from '../types/worker'

interface WorkerGlobalLike {
  postMessage(message: WorkerResponse): void
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<WorkerProcessRequest>) => void,
  ): void
  crossOriginIsolated?: boolean
}

const ctx = self as unknown as WorkerGlobalLike

let activeJobId = 0
let downloadTracker = new Map<string, { current: number; total: number }>()
let hasCompletedDownload = false
let lastEmitTime = 0

function post(message: WorkerResponse): void {
  ctx.postMessage(message)
}

function formatDetailForCompute(key: string): { percent: number; detail: string } {
  switch (key) {
    case 'compute:decode':
      return { percent: 12, detail: 'Reading image pixels…' }
    case 'compute:inference':
      return { percent: 38, detail: 'Finding subject edges…' }
    case 'compute:mask':
      return { percent: 80, detail: 'Refining transparency mask…' }
    case 'compute:encode':
      return { percent: 94, detail: 'Saving full-resolution PNG…' }
    default:
      return { percent: 50, detail: 'Removing background…' }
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
    // Throttle rapid chunk events to ~20fps so main thread stays silky smooth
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
      crossOriginIsolated: Boolean(self.crossOriginIsolated),
    })
    return
  }

  if (key.startsWith('compute:')) {
    hasCompletedDownload = true
    const mapped = formatDetailForCompute(key)
    const percent = key === 'compute:encode' && total > 0 && current >= total ? 100 : mapped.percent
    post({
      type: 'progress',
      id: jobId,
      stage: 'processing',
      percent,
      detail: mapped.detail,
      crossOriginIsolated: Boolean(self.crossOriginIsolated),
    })
  }
}

// Keep config reference fields stable so @imgly/background-removal memoizes the
// loaded ONNX session across consecutive images in the same worker.
const inferenceConfig: Config = {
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

ctx.addEventListener('message', async (event: MessageEvent<WorkerProcessRequest>) => {
  const data = event.data
  if (!data || data.type !== 'process') return

  const jobId = data.id
  activeJobId = jobId
  downloadTracker = new Map()
  lastEmitTime = 0

  const startTime = performance.now()

  post({
    type: 'progress',
    id: jobId,
    stage: hasCompletedDownload ? 'processing' : 'downloading',
    percent: hasCompletedDownload ? 8 : null,
    detail: hasCompletedDownload
      ? 'Preparing your image…'
      : 'Connecting to AI model cache…',
    crossOriginIsolated: Boolean(self.crossOriginIsolated),
  })

  try {
    const resultBlob = await removeBackground(data.imageBlob, inferenceConfig)
    if (activeJobId !== jobId) return

    post({
      type: 'result',
      id: jobId,
      blob: resultBlob,
      durationMs: Math.round(performance.now() - startTime),
      crossOriginIsolated: Boolean(self.crossOriginIsolated),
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
