import { useCallback, useEffect, useRef, useState } from 'react'
import { CompareEditor } from './components/CompareEditor'
import { Header } from './components/Header'
import { ProcessingView } from './components/ProcessingView'
import { UploadView } from './components/UploadView'
import type {
  ProcessingStage,
  SampleImage,
  WorkerResponse,
} from './types/worker'

const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const ALLOWED_EXT_RE = /\.(png|jpe?g|webp)$/i

type AppPhase = 'upload' | 'processing' | 'done'

export function App() {
  const workerRef = useRef<Worker | null>(null)
  const jobIdRef = useRef(0)
  const activeBlobRef = useRef<Blob | null>(null)

  const [phase, setPhase] = useState<AppPhase>('upload')
  const [originalUrl, setOriginalUrl] = useState<string | null>(null)
  const [resultUrl, setResultUrl] = useState<string | null>(null)
  const [resultBlob, setResultBlob] = useState<Blob | null>(null)
  const [filename, setFilename] = useState('image.png')
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [durationMs, setDurationMs] = useState<number | null>(null)

  const [stage, setStage] = useState<ProcessingStage>('downloading')
  const [percent, setPercent] = useState<number | null>(null)
  const [detail, setDetail] = useState('Connecting to AI model cache…')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')

  // Clean up object URLs whenever replaced or unmounted
  const originalUrlRef = useRef<string | null>(null)
  const resultUrlRef = useRef<string | null>(null)

  useEffect(() => {
    originalUrlRef.current = originalUrl
  }, [originalUrl])

  useEffect(() => {
    resultUrlRef.current = resultUrl
  }, [resultUrl])

  const announce = useCallback((message: string) => {
    setAnnouncement('')
    window.requestAnimationFrame(() => {
      setAnnouncement(message)
    })
  }, [])

  const measureImage = useCallback(async (url: string) => {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('Image dimensions could not be read.'))
      img.src = url
    })
    return { width: img.naturalWidth, height: img.naturalHeight }
  }, [])

  const createWorker = useCallback(() => {
    const worker = new Worker(
      new URL('./workers/bgRemoval.worker.ts', import.meta.url),
      { type: 'module' },
    )

    worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data
      if (!msg || msg.id !== jobIdRef.current) return

      if (msg.type === 'progress') {
        setStage(msg.stage)
        setPercent(msg.percent)
        setDetail(msg.detail)
        return
      }

      if (msg.type === 'result') {
        if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current)
        const nextResultUrl = URL.createObjectURL(msg.blob)
        setResultBlob(msg.blob)
        setResultUrl(nextResultUrl)
        setDurationMs(msg.durationMs)
        setPercent(100)
        setPhase('done')
        setErrorMessage(null)
        announce('Background removed. Ready to compare and download.')
        return
      }

      if (msg.type === 'error') {
        setErrorMessage(msg.message)
        announce(`Error: ${msg.message}`)
      }
    })

    worker.addEventListener('error', (event) => {
      event.preventDefault()
      setErrorMessage(
        'The background removal engine stopped unexpectedly. Click Try again to restart it.',
      )
      announce('Error: processing engine stopped unexpectedly.')
    })

    return worker
  }, [announce])

  const getWorker = useCallback(() => {
    if (!workerRef.current) {
      workerRef.current = createWorker()
    }
    return workerRef.current
  }, [createWorker])

  const resetWorker = useCallback(() => {
    if (workerRef.current) {
      workerRef.current.terminate()
      workerRef.current = null
    }
  }, [])

  // Terminate worker and revoke object URLs on unmount
  useEffect(() => {
    return () => {
      if (workerRef.current) {
        workerRef.current.terminate()
        workerRef.current = null
      }
      if (originalUrlRef.current) URL.revokeObjectURL(originalUrlRef.current)
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current)
    }
  }, [])

  const startProcessing = useCallback(
    async (blob: Blob, name: string) => {
      if (originalUrlRef.current) URL.revokeObjectURL(originalUrlRef.current)
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current)

      const nextOriginalUrl = URL.createObjectURL(blob)
      activeBlobRef.current = blob
      setOriginalUrl(nextOriginalUrl)
      setResultUrl(null)
      setResultBlob(null)
      setFilename(name)
      setDurationMs(null)
      setErrorMessage(null)
      setStage('downloading')
      setPercent(null)
      setDetail('Preparing your image…')
      setPhase('processing')

      try {
        const size = await measureImage(nextOriginalUrl)
        setDimensions(size)
      } catch {
        setErrorMessage('Could not read that image. Please choose a valid PNG, JPG, or WebP file.')
        return
      }

      const nextJobId = ++jobIdRef.current
      announce(`Processing ${name}`)

      const worker = getWorker()
      worker.postMessage({
        type: 'process',
        id: nextJobId,
        imageBlob: blob,
      })
    },
    [announce, getWorker, measureImage],
  )

  const handleFileSelected = useCallback(
    (file: File) => {
      const validType = ALLOWED_TYPES.has(file.type) || ALLOWED_EXT_RE.test(file.name)
      if (!validType) {
        setErrorMessage('Unsupported file type. Please choose a PNG, JPG, or WebP image.')
        return
      }
      void startProcessing(file, file.name || 'image.png')
    },
    [startProcessing],
  )

  const handleSampleSelected = useCallback(
    async (sample: SampleImage) => {
      setErrorMessage(null)
      try {
        const response = await fetch(sample.url)
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }
        const blob = await response.blob()
        void startProcessing(blob, sample.filename)
      } catch {
        setErrorMessage('Could not load the sample image. Please try uploading one instead.')
      }
    },
    [startProcessing],
  )

  const handleReset = useCallback(() => {
    jobIdRef.current += 1
    if (phase === 'processing') {
      resetWorker()
    }
    if (originalUrlRef.current) URL.revokeObjectURL(originalUrlRef.current)
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current)
    activeBlobRef.current = null
    setOriginalUrl(null)
    setResultUrl(null)
    setResultBlob(null)
    setDimensions({ width: 0, height: 0 })
    setDurationMs(null)
    setErrorMessage(null)
    setPercent(null)
    setPhase('upload')
  }, [phase, resetWorker])

  const handleRetry = useCallback(() => {
    if (!activeBlobRef.current) {
      handleReset()
      return
    }
    resetWorker()
    void startProcessing(activeBlobRef.current, filename)
  }, [filename, handleReset, resetWorker, startProcessing])

  // Global clipboard paste (Ctrl+V / Cmd+V) support from any screen
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return
      }
      const items = event.clipboardData?.items
      if (!items) return
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) {
            event.preventDefault()
            handleFileSelected(file)
            return
          }
        }
      }
    }

    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [handleFileSelected])

  // Allow dropping a new image right onto the editor screen too
  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      if (phase === 'done') {
        event.preventDefault()
      }
    }
    const onDrop = (event: DragEvent) => {
      if (phase !== 'done') return
      event.preventDefault()
      const file = event.dataTransfer?.files?.[0]
      if (file) handleFileSelected(file)
    }

    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [handleFileSelected, phase])

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <Header showReset={phase !== 'upload'} onReset={handleReset} />

      <main className="flex flex-1 flex-col">
        {phase === 'upload' && (
          <UploadView
            errorMessage={errorMessage}
            onFileSelected={handleFileSelected}
            onSampleSelected={handleSampleSelected}
            onDismissError={() => setErrorMessage(null)}
          />
        )}

        {phase === 'processing' && originalUrl && (
          <ProcessingView
            originalUrl={originalUrl}
            filename={filename}
            stage={stage}
            percent={percent}
            detail={detail}
            errorMessage={errorMessage}
            onCancel={handleReset}
            onRetry={handleRetry}
            onChooseAnother={handleReset}
          />
        )}

        {phase === 'done' && originalUrl && resultUrl && resultBlob && (
          <CompareEditor
            originalUrl={originalUrl}
            resultUrl={resultUrl}
            resultBlob={resultBlob}
            filename={filename}
            naturalWidth={dimensions.width}
            naturalHeight={dimensions.height}
            durationMs={durationMs}
            onChangeImage={handleReset}
            onAnnounce={announce}
          />
        )}
      </main>

      {/* Polite live region for screen reader announcements */}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  )
}

export default App
