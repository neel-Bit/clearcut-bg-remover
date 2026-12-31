import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  Brush,
  Check,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Hand,
  Image as ImageIcon,
  ImagePlus,
  Lasso,
  MoveHorizontal,
  Redo2,
  RotateCcw,
  Sparkles,
  SplitSquareHorizontal,
  Undo2,
  WandSparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { BackgroundPreset, InferenceEngine } from '../types/worker'
import type { SmartSelectResponse } from '../workers/smartSelect.worker'
import { downloadEditedPng, normalizeHex } from '../utils/exportPng'
import {
  applyLassoToMask,
  applyRemoveMaskROI,
  compositeCutoutToCanvas,
  extractSourceImageData,
  paintMaskStroke,
  renderStripedMaskOverlay,
  restoreMaskAlpha,
  samplePatchLab,
  snapshotMaskAlpha,
  type LabColor,
  type Point,
} from '../utils/maskCanvas'

interface CompareEditorProps {
  originalImg: HTMLImageElement
  originalUrl: string
  initialMaskCanvas: HTMLCanvasElement
  filename: string
  durationMs: number | null
  engine: InferenceEngine | null
  onChangeImage: () => void
  onAnnounce: (message: string) => void
}

type EditorMode = 'compare' | 'circle' | 'brush'
type BrushAction = 'restore' | 'erase'
type BrushShape = 'brush' | 'lasso'
type CirclePhase = 'idle' | 'drawing' | 'working'

const DEFAULT_CUSTOM_HEX = '#0F766E'
const MAX_HISTORY = 14
const DEFAULT_CIRCLE_BRUSH_SIZE = 42
const MIN_SELECTION_PREVIEW_MS = 650
const MIN_ZOOM = 1
const MAX_ZOOM = 6
const ZOOM_STEP = 0.5

export function CompareEditor({
  originalImg,
  originalUrl,
  initialMaskCanvas,
  filename,
  durationMs,
  engine,
  onChangeImage,
  onAnnounce,
}: CompareEditorProps) {
  const sliderId = useId()
  const hexInputId = useId()
  const colorInputId = useId()
  const brushRadiusId = useId()
  const brushSoftnessId = useId()
  const edgeTolId = useId()
  const circleBrushId = useId()
  const circleSensId = useId()
  const stripePatternId = useId()

  const stageRef = useRef<HTMLDivElement | null>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const selectionOverlayRef = useRef<HTMLCanvasElement | null>(null)
  const maskCanvasRef = useRef<HTMLCanvasElement>(initialMaskCanvas)
  const sourceDataRef = useRef<ImageData | null>(null)
  const initialAlphaRef = useRef<Uint8Array | null>(null)
  const undoStackRef = useRef<Uint8Array[]>([])
  const redoStackRef = useRef<Uint8Array[]>([])
  const lastPointerRef = useRef<Point | null>(null)
  const strokeSeedRef = useRef<LabColor | null>(null)
  const lassoPointsRef = useRef<Point[]>([])
  const lassoRectRef = useRef<{ width: number; height: number } | null>(null)
  const isDrawingRef = useRef(false)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const smartWorkerRef = useRef<Worker | null>(null)
  const smartJobIdRef = useRef(0)
  const pendingApplyTimerRef = useRef<number | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const zoomRef = useRef(1)
  const panRef = useRef<Point>({ x: 0, y: 0 })
  const isPanningRef = useRef(false)
  const panStartRef = useRef<{ clientX: number; clientY: number; panX: number; panY: number } | null>(
    null,
  )
  const spaceDownRef = useRef(false)

  const [mode, setMode] = useState<EditorMode>('compare')
  const [brushAction, setBrushAction] = useState<BrushAction>('restore')
  const [brushShape, setBrushShape] = useState<BrushShape>('brush')
  const [brushRadius, setBrushRadius] = useState(24) // display px radius (diameter = 2 * radius)
  const [brushSoftness, setBrushSoftness] = useState(35) // 0..100
  const [edgeDetect, setEdgeDetect] = useState(true)
  const [edgeTolerance, setEdgeTolerance] = useState(30) // 8..60
  const [showGuide, setShowGuide] = useState(true)

  // Zoom & pan state for inspecting and cleaning fine edges
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 })
  const [panToolActive, setPanToolActive] = useState(false)
  const [isSpaceDown, setIsSpaceDown] = useState(false)
  const [isPanning, setIsPanning] = useState(false)

  // Circle to Remove state (rough circle -> auto-detect kept object -> remove rest)
  const [circleBrushSize, setCircleBrushSize] = useState(DEFAULT_CIRCLE_BRUSH_SIZE)
  const [circleSensitivity, setCircleSensitivity] = useState(50) // 0..100
  const [circlePhase, setCirclePhase] = useState<CirclePhase>('idle')
  const [hasSelectionOverlay, setHasSelectionOverlay] = useState(false)
  const [removalToast, setRemovalToast] = useState<string | null>(null)

  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; visible: boolean }>({
    x: 0,
    y: 0,
    visible: false,
  })
  const [lassoPreview, setLassoPreview] = useState<{
    points: Point[]
    width: number
    height: number
  } | null>(null)

  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [hasEdits, setHasEdits] = useState(false)

  // Start split slightly left of center so the cutout shines immediately
  const [splitPos, setSplitPos] = useState(32)
  const [background, setBackground] = useState<BackgroundPreset>({ kind: 'transparent' })
  const [customHex, setCustomHex] = useState(DEFAULT_CUSTOM_HEX)
  const [hexDraft, setHexDraft] = useState(DEFAULT_CUSTOM_HEX)
  const [isExporting, setIsExporting] = useState(false)

  const naturalWidth = originalImg.naturalWidth
  const naturalHeight = originalImg.naturalHeight
  const ratio =
    naturalWidth > 0 && naturalHeight > 0 ? naturalWidth / naturalHeight : 4 / 3
  const aspectRatio =
    naturalWidth > 0 && naturalHeight > 0 ? `${naturalWidth} / ${naturalHeight}` : '4 / 3'

  const renderPreview = useCallback(() => {
    const canvas = previewCanvasRef.current
    const maskCanvas = maskCanvasRef.current
    if (!canvas || !maskCanvas) return
    if (canvas.width !== maskCanvas.width || canvas.height !== maskCanvas.height) {
      canvas.width = maskCanvas.width
      canvas.height = maskCanvas.height
    }
    compositeCutoutToCanvas({
      target: canvas,
      originalImg,
      maskCanvas,
    })
  }, [originalImg])

  // Initialize working mask canvas, source pixels cache & baseline snapshot
  useEffect(() => {
    maskCanvasRef.current = initialMaskCanvas
    sourceDataRef.current = extractSourceImageData(
      originalImg,
      initialMaskCanvas.width,
      initialMaskCanvas.height,
    )
    initialAlphaRef.current = snapshotMaskAlpha(initialMaskCanvas)
    undoStackRef.current = []
    redoStackRef.current = []
    renderPreview()
  }, [initialMaskCanvas, originalImg, renderPreview])

  const syncHistoryState = useCallback(() => {
    setCanUndo(undoStackRef.current.length > 0)
    setCanRedo(redoStackRef.current.length > 0)
  }, [])

  const pushUndoSnapshot = useCallback(() => {
    undoStackRef.current.push(snapshotMaskAlpha(maskCanvasRef.current))
    if (undoStackRef.current.length > MAX_HISTORY) {
      undoStackRef.current.shift()
    }
    redoStackRef.current = []
    syncHistoryState()
  }, [syncHistoryState])

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop()
    if (!prev) return
    redoStackRef.current.push(snapshotMaskAlpha(maskCanvasRef.current))
    restoreMaskAlpha(maskCanvasRef.current, prev)
    renderPreview()
    syncHistoryState()
    setHasEdits(undoStackRef.current.length > 0)
    onAnnounce('Undid edit')
  }, [onAnnounce, renderPreview, syncHistoryState])

  const handleRedo = useCallback(() => {
    const next = redoStackRef.current.pop()
    if (!next) return
    undoStackRef.current.push(snapshotMaskAlpha(maskCanvasRef.current))
    restoreMaskAlpha(maskCanvasRef.current, next)
    renderPreview()
    syncHistoryState()
    setHasEdits(true)
    onAnnounce('Redid edit')
  }, [onAnnounce, renderPreview, syncHistoryState])

  const clearSelectionOverlay = useCallback(() => {
    const overlay = selectionOverlayRef.current
    if (overlay) {
      const ctx = overlay.getContext('2d')
      ctx?.clearRect(0, 0, overlay.width, overlay.height)
    }
    setHasSelectionOverlay(false)
  }, [])

  const showRemovalToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
    }
    setRemovalToast(message)
    toastTimerRef.current = window.setTimeout(() => {
      setRemovalToast(null)
      toastTimerRef.current = null
    }, 5200)
  }, [])

  const terminateSmartWorker = useCallback(() => {
    if (smartWorkerRef.current) {
      smartWorkerRef.current.terminate()
      smartWorkerRef.current = null
    }
  }, [])

  const cancelCircleRemove = useCallback(() => {
    smartJobIdRef.current += 1
    if (pendingApplyTimerRef.current !== null) {
      window.clearTimeout(pendingApplyTimerRef.current)
      pendingApplyTimerRef.current = null
    }
    terminateSmartWorker()
    clearSelectionOverlay()
    setLassoPreview(null)
    lassoPointsRef.current = []
    lassoRectRef.current = null
    setCirclePhase('idle')
    onAnnounce('Selection canceled. Image unchanged.')
  }, [clearSelectionOverlay, onAnnounce, terminateSmartWorker])

  // Clean up background worker and timers on unmount
  useEffect(() => {
    return () => {
      smartJobIdRef.current += 1
      if (pendingApplyTimerRef.current !== null) {
        window.clearTimeout(pendingApplyTimerRef.current)
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current)
      }
      if (smartWorkerRef.current) {
        smartWorkerRef.current.terminate()
        smartWorkerRef.current = null
      }
    }
  }, [])

  const runCircleRemoveDetection = useCallback(
    (pts: Point[], rect: { width: number; height: number }, zoomLevel: number) => {
      const source = sourceDataRef.current
      const maskCanvas = maskCanvasRef.current
      if (!source || !maskCanvas || pts.length < 3 || rect.width <= 0 || rect.height <= 0) {
        return
      }

      const scaleX = maskCanvas.width / rect.width
      const scaleY = maskCanvas.height / rect.height
      const scaledPoints = pts.map((p) => ({ x: p.x * scaleX, y: p.y * scaleY }))
      const strokeWidthCanvas = (circleBrushSize / Math.max(1, zoomLevel)) * scaleX

      const currentAlpha = snapshotMaskAlpha(maskCanvas)
      const aiAlpha = initialAlphaRef.current
        ? new Uint8Array(initialAlphaRef.current)
        : new Uint8Array(currentAlpha)
      const rgbaCopy = new Uint8ClampedArray(source.data)

      const jobId = ++smartJobIdRef.current
      const startedAt = performance.now()
      setCirclePhase('working')
      setLassoPreview(null)
      clearSelectionOverlay()
      onAnnounce('Working on your selection. Detecting object to keep.')

      if (!smartWorkerRef.current) {
        smartWorkerRef.current = new Worker(
          new URL('../workers/smartSelect.worker.ts', import.meta.url),
          { type: 'module' },
        )
      }

      const worker = smartWorkerRef.current
      const handleMessage = (event: MessageEvent<SmartSelectResponse>) => {
        const msg = event.data
        if (!msg || msg.id !== jobId) return
        worker.removeEventListener('message', handleMessage)
        worker.removeEventListener('error', handleError)

        if (jobId !== smartJobIdRef.current) return

        if (msg.type === 'error' || !msg.result || msg.result.removedPixelCount === 0) {
          clearSelectionOverlay()
          setCirclePhase('idle')
          onAnnounce(
            msg.type === 'error'
              ? 'Could not detect a removable region. Try circling again.'
              : 'No removable area detected inside that loop.',
          )
          return
        }

        const res = msg.result
        const overlay = selectionOverlayRef.current
        if (overlay) {
          renderStripedMaskOverlay({
            target: overlay,
            canvasWidth: maskCanvas.width,
            canvasHeight: maskCanvas.height,
            x: res.x,
            y: res.y,
            width: res.width,
            height: res.height,
            removeMask: res.removeMask,
          })
          setHasSelectionOverlay(true)
        }

        const elapsed = performance.now() - startedAt
        const holdMs = Math.max(280, MIN_SELECTION_PREVIEW_MS - elapsed)
        pendingApplyTimerRef.current = window.setTimeout(() => {
          pendingApplyTimerRef.current = null
          if (jobId !== smartJobIdRef.current) return
          pushUndoSnapshot()
          applyRemoveMaskROI({
            maskCanvas: maskCanvasRef.current,
            x: res.x,
            y: res.y,
            width: res.width,
            height: res.height,
            removeMask: res.removeMask,
          })
          renderPreview()
          clearSelectionOverlay()
          setCirclePhase('idle')
          setHasEdits(true)
          const label =
            res.keptInsideLoopCount > 80
              ? 'Removed selection · Kept object safe'
              : 'Removed selected area'
          showRemovalToast(label)
          onAnnounce(`${label}. Press Ctrl+Z to undo.`)
        }, holdMs)
      }

      const handleError = (event: ErrorEvent) => {
        event.preventDefault()
        worker.removeEventListener('message', handleMessage)
        worker.removeEventListener('error', handleError)
        if (jobId !== smartJobIdRef.current) return
        terminateSmartWorker()
        clearSelectionOverlay()
        setCirclePhase('idle')
        onAnnounce('Selection engine stopped unexpectedly. Please try again.')
      }

      worker.addEventListener('message', handleMessage)
      worker.addEventListener('error', handleError)

      worker.postMessage(
        {
          type: 'circle-remove',
          id: jobId,
          input: {
            rgba: rgbaCopy,
            width: source.width,
            height: source.height,
            currentAlpha,
            aiAlpha,
            points: scaledPoints,
            strokeWidth: strokeWidthCanvas,
            sensitivity: circleSensitivity,
          },
        },
        [rgbaCopy.buffer, currentAlpha.buffer, aiAlpha.buffer],
      )
    },
    [
      circleBrushSize,
      circleSensitivity,
      clearSelectionOverlay,
      onAnnounce,
      pushUndoSnapshot,
      renderPreview,
      showRemovalToast,
      terminateSmartWorker,
    ],
  )

  const handleResetMask = useCallback(() => {
    if (!initialAlphaRef.current) return
    if (circlePhase === 'working') cancelCircleRemove()
    pushUndoSnapshot()
    restoreMaskAlpha(maskCanvasRef.current, initialAlphaRef.current)
    renderPreview()
    setHasEdits(false)
    setRemovalToast(null)
    onAnnounce('Reset mask back to original AI cutout')
  }, [cancelCircleRemove, circlePhase, onAnnounce, pushUndoSnapshot, renderPreview])

  const handleRestoreFullPhoto = useCallback(() => {
    if (circlePhase === 'working') cancelCircleRemove()
    const maskCanvas = maskCanvasRef.current
    const fullAlpha = new Uint8Array(maskCanvas.width * maskCanvas.height)
    fullAlpha.fill(255)
    pushUndoSnapshot()
    restoreMaskAlpha(maskCanvas, fullAlpha)
    renderPreview()
    setHasEdits(true)
    onAnnounce('Restored full original photo. Circle any area to remove it.')
  }, [cancelCircleRemove, circlePhase, onAnnounce, pushUndoSnapshot, renderPreview])

  // Keep refs in sync for non-passive wheel & pointer listeners
  useEffect(() => {
    zoomRef.current = zoom
  }, [zoom])

  useEffect(() => {
    panRef.current = pan
  }, [pan])

  const clampPan = useCallback((nextPan: Point, nextZoom: number, rectW: number, rectH: number): Point => {
    if (nextZoom <= 1 || rectW <= 0 || rectH <= 0) {
      return { x: 0, y: 0 }
    }
    const minX = rectW * (1 - nextZoom)
    const minY = rectH * (1 - nextZoom)
    return {
      x: Math.max(minX, Math.min(0, nextPan.x)),
      y: Math.max(minY, Math.min(0, nextPan.y)),
    }
  }, [])

  const applyZoomAt = useCallback(
    (targetZoom: number, anchorX?: number, anchorY?: number) => {
      const stage = stageRef.current
      const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(targetZoom * 100) / 100))
      if (!stage) {
        setZoom(clampedZoom)
        zoomRef.current = clampedZoom
        if (clampedZoom <= 1) {
          setPan({ x: 0, y: 0 })
          panRef.current = { x: 0, y: 0 }
          setPanToolActive(false)
        }
        return
      }

      const rect = stage.getBoundingClientRect()
      const currentZoom = zoomRef.current
      const currentPan = panRef.current
      const px = anchorX ?? rect.width * 0.5
      const py = anchorY ?? rect.height * 0.5

      const imgX = (px - currentPan.x) / currentZoom
      const imgY = (py - currentPan.y) / currentZoom

      const nextPan = clampPan(
        {
          x: px - imgX * clampedZoom,
          y: py - imgY * clampedZoom,
        },
        clampedZoom,
        rect.width,
        rect.height,
      )

      zoomRef.current = clampedZoom
      panRef.current = nextPan
      setZoom(clampedZoom)
      setPan(nextPan)
      if (clampedZoom <= 1) {
        setPanToolActive(false)
      }
    },
    [clampPan],
  )

  const handleZoomIn = useCallback(() => {
    const next = zoomRef.current + (zoomRef.current >= 2.5 ? 0.75 : ZOOM_STEP)
    applyZoomAt(next)
    onAnnounce(`Zoomed to ${Math.round(Math.min(MAX_ZOOM, next) * 100)}%`)
  }, [applyZoomAt, onAnnounce])

  const handleZoomOut = useCallback(() => {
    const next = zoomRef.current - (zoomRef.current > 2.5 ? 0.75 : ZOOM_STEP)
    applyZoomAt(next)
    onAnnounce(`Zoomed to ${Math.round(Math.max(MIN_ZOOM, next) * 100)}%`)
  }, [applyZoomAt, onAnnounce])

  const handleResetZoom = useCallback(() => {
    applyZoomAt(1)
    onAnnounce('Zoom reset to fit (100%)')
  }, [applyZoomAt, onAnnounce])

  // Cursor-centered mouse wheel zoom (non-passive so the page doesn't scroll)
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = stage.getBoundingClientRect()
      const px = event.clientX - rect.left
      const py = event.clientY - rect.top
      const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18
      applyZoomAt(zoomRef.current * factor, px, py)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [applyZoomAt])

  // Keyboard shortcuts across modes (Zoom + / - / 0, hold Space to pan, Undo/Redo, [ ] size, Esc cancel)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return

      if (event.code === 'Space' && !event.repeat && zoomRef.current > 1) {
        event.preventDefault()
        spaceDownRef.current = true
        setIsSpaceDown(true)
        return
      }

      if (event.key === 'Escape' && circlePhase === 'working') {
        event.preventDefault()
        cancelCircleRemove()
        return
      }

      if ((event.key === '+' || event.key === '=') && !event.altKey) {
        event.preventDefault()
        handleZoomIn()
        return
      }
      if (event.key === '-' && !event.altKey) {
        event.preventDefault()
        handleZoomOut()
        return
      }
      if (event.key === '0' && !event.altKey) {
        event.preventDefault()
        handleResetZoom()
        return
      }

      if (mode !== 'brush' && mode !== 'circle') return

      const mod = event.metaKey || event.ctrlKey
      if (mod && event.key.toLowerCase() === 'z' && !event.shiftKey) {
        event.preventDefault()
        handleUndo()
      } else if (
        (mod && event.key.toLowerCase() === 'y') ||
        (mod && event.key.toLowerCase() === 'z' && event.shiftKey)
      ) {
        event.preventDefault()
        handleRedo()
      } else if (event.key === '[') {
        event.preventDefault()
        if (mode === 'circle') {
          setCircleBrushSize((s) => Math.max(16, s - 6))
        } else {
          setBrushRadius((r) => Math.max(4, r - 4))
        }
      } else if (event.key === ']') {
        event.preventDefault()
        if (mode === 'circle') {
          setCircleBrushSize((s) => Math.min(96, s + 6))
        } else {
          setBrushRadius((r) => Math.min(120, r + 4))
        }
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        spaceDownRef.current = false
        setIsSpaceDown(false)
      }
    }
    const onBlur = () => {
      spaceDownRef.current = false
      setIsSpaceDown(false)
      isPanningRef.current = false
      setIsPanning(false)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [
    cancelCircleRemove,
    circlePhase,
    handleRedo,
    handleResetZoom,
    handleUndo,
    handleZoomIn,
    handleZoomOut,
    mode,
  ])

  // Roving tabindex fallback for browsers without native focusgroup support
  useEffect(() => {
    const bar = toolbarRef.current
    if (!bar || 'focusGroup' in HTMLElement.prototype) return

    const getItems = () =>
      Array.from(bar.querySelectorAll<HTMLElement>('button, input[type="color"], input[type="text"]'))

    const items = getItems()
    items.forEach((el, i) => {
      el.tabIndex = i === 0 ? 0 : -1
    })

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      const current = getItems()
      if (!current.includes(target)) return
      current.forEach((el) => {
        el.tabIndex = el === target ? 0 : -1
      })
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (!target || target.tagName === 'INPUT') return
      const current = getItems()
      const idx = current.indexOf(target)
      if (idx === -1) return

      const rtl = getComputedStyle(bar).direction === 'rtl'
      let nextIdx = -1
      if (event.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + current.length) % current.length
      else if (event.key === 'ArrowLeft')
        nextIdx = (idx + (rtl ? 1 : -1) + current.length) % current.length
      else if (event.key === 'Home') nextIdx = 0
      else if (event.key === 'End') nextIdx = current.length - 1

      if (nextIdx !== -1) {
        event.preventDefault()
        current[nextIdx]?.focus()
      }
    }

    bar.addEventListener('focusin', onFocusIn)
    bar.addEventListener('keydown', onKeyDown)
    return () => {
      bar.removeEventListener('focusin', onFocusIn)
      bar.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  function getCanvasCoords(event: ReactPointerEvent<HTMLDivElement>) {
    const stage = stageRef.current
    const maskCanvas = maskCanvasRef.current
    if (!stage || !maskCanvas) return null
    const rect = stage.getBoundingClientRect()
    const currentZoom = zoomRef.current
    const currentPan = panRef.current
    const screenX = Math.max(0, Math.min(rect.width, event.clientX - rect.left))
    const screenY = Math.max(0, Math.min(rect.height, event.clientY - rect.top))
    const displayX = Math.max(0, Math.min(rect.width, (screenX - currentPan.x) / currentZoom))
    const displayY = Math.max(0, Math.min(rect.height, (screenY - currentPan.y) / currentZoom))
    const scaleX = maskCanvas.width / rect.width
    const scaleY = maskCanvas.height / rect.height
    return {
      rectWidth: rect.width,
      rectHeight: rect.height,
      screenX,
      screenY,
      displayX,
      displayY,
      canvasX: displayX * scaleX,
      canvasY: displayY * scaleY,
      canvasRadius: (brushRadius / currentZoom) * scaleX,
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const currentZoom = zoomRef.current
    const wantsPan =
      currentZoom > 1 &&
      (event.button === 1 || (event.button === 0 && (panToolActive || spaceDownRef.current)))

    if (wantsPan) {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      isPanningRef.current = true
      setIsPanning(true)
      panStartRef.current = {
        clientX: event.clientX,
        clientY: event.clientY,
        panX: panRef.current.x,
        panY: panRef.current.y,
      }
      return
    }

    if ((mode !== 'brush' && mode !== 'circle') || event.button !== 0) return
    if (mode === 'circle' && circlePhase === 'working') return
    const coords = getCanvasCoords(event)
    const ctx = maskCanvasRef.current.getContext('2d', { willReadFrequently: true })
    if (!coords || !ctx) return

    event.currentTarget.setPointerCapture(event.pointerId)
    isDrawingRef.current = true
    setCursorPos({ x: coords.screenX, y: coords.screenY, visible: true })

    if (mode === 'circle') {
      setRemovalToast(null)
      setCirclePhase('drawing')
      const startPt: Point = { x: coords.displayX, y: coords.displayY }
      lassoPointsRef.current = [startPt]
      lassoRectRef.current = { width: coords.rectWidth, height: coords.rectHeight }
      setLassoPreview({
        points: [startPt],
        width: coords.rectWidth,
        height: coords.rectHeight,
      })
      return
    }

    if (brushShape === 'lasso') {
      const startPt: Point = { x: coords.displayX, y: coords.displayY }
      lassoPointsRef.current = [startPt]
      lassoRectRef.current = { width: coords.rectWidth, height: coords.rectHeight }
      setLassoPreview({
        points: [startPt],
        width: coords.rectWidth,
        height: coords.rectHeight,
      })
      return
    }

    // Freehand Brush mode
    pushUndoSnapshot()
    lastPointerRef.current = { x: coords.canvasX, y: coords.canvasY }
    strokeSeedRef.current =
      edgeDetect && sourceDataRef.current
        ? samplePatchLab(sourceDataRef.current, coords.canvasX, coords.canvasY)
        : null

    paintMaskStroke({
      ctx,
      fromX: coords.canvasX,
      fromY: coords.canvasY,
      toX: coords.canvasX,
      toY: coords.canvasY,
      radius: coords.canvasRadius,
      softness: brushSoftness / 100,
      mode: brushAction,
      edgeDetect,
      tolerance: edgeTolerance,
      source: sourceDataRef.current,
      seedLab: strokeSeedRef.current,
    })
    renderPreview()
    setHasEdits(true)
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (isPanningRef.current && panStartRef.current && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect()
      const dx = event.clientX - panStartRef.current.clientX
      const dy = event.clientY - panStartRef.current.clientY
      const nextPan = clampPan(
        { x: panStartRef.current.panX + dx, y: panStartRef.current.panY + dy },
        zoomRef.current,
        rect.width,
        rect.height,
      )
      panRef.current = nextPan
      setPan(nextPan)
      return
    }

    if (mode !== 'brush' && mode !== 'circle') return
    const coords = getCanvasCoords(event)
    if (!coords) return

    setCursorPos({ x: coords.screenX, y: coords.screenY, visible: true })

    if (!isDrawingRef.current) return

    if (mode === 'circle' || brushShape === 'lasso') {
      const pts = lassoPointsRef.current
      const last = pts[pts.length - 1]
      const minStep = (mode === 'circle' ? 3 : 4) / Math.max(1, zoomRef.current)
      if (!last || Math.hypot(coords.displayX - last.x, coords.displayY - last.y) >= minStep) {
        const nextPt = { x: coords.displayX, y: coords.displayY }
        pts.push(nextPt)
        lassoRectRef.current = { width: coords.rectWidth, height: coords.rectHeight }
        setLassoPreview({
          points: [...pts],
          width: coords.rectWidth,
          height: coords.rectHeight,
        })
      }
      return
    }

    if (!lastPointerRef.current) return
    const ctx = maskCanvasRef.current.getContext('2d', { willReadFrequently: true })
    if (!ctx) return

    paintMaskStroke({
      ctx,
      fromX: lastPointerRef.current.x,
      fromY: lastPointerRef.current.y,
      toX: coords.canvasX,
      toY: coords.canvasY,
      radius: coords.canvasRadius,
      softness: brushSoftness / 100,
      mode: brushAction,
      edgeDetect,
      tolerance: edgeTolerance,
      source: sourceDataRef.current,
      seedLab: strokeSeedRef.current,
    })
    lastPointerRef.current = { x: coords.canvasX, y: coords.canvasY }
    renderPreview()
  }

  function handlePointerUp() {
    if (isPanningRef.current) {
      isPanningRef.current = false
      panStartRef.current = null
      setIsPanning(false)
      return
    }

    if (!isDrawingRef.current) return
    isDrawingRef.current = false
    lastPointerRef.current = null
    strokeSeedRef.current = null

    if (mode === 'circle') {
      const pts = lassoPointsRef.current
      const rect = lassoRectRef.current
      lassoPointsRef.current = []
      lassoRectRef.current = null
      if (pts.length >= 3 && rect && rect.width > 0 && rect.height > 0) {
        runCircleRemoveDetection(pts, rect, zoomRef.current)
      } else {
        setLassoPreview(null)
        setCirclePhase('idle')
      }
      return
    }

    if (brushShape === 'lasso') {
      const pts = lassoPointsRef.current
      const rect = lassoRectRef.current
      lassoPointsRef.current = []
      lassoRectRef.current = null
      setLassoPreview(null)

      if (pts.length >= 3 && rect && rect.width > 0 && rect.height > 0) {
        const maskCanvas = maskCanvasRef.current
        const scaleX = maskCanvas.width / rect.width
        const scaleY = maskCanvas.height / rect.height
        const scaledPoints = pts.map((p) => ({ x: p.x * scaleX, y: p.y * scaleY }))

        pushUndoSnapshot()
        const changed = applyLassoToMask({
          maskCanvas,
          points: scaledPoints,
          mode: brushAction,
          softness: brushSoftness / 100,
          edgeDetect,
          tolerance: edgeTolerance,
          source: sourceDataRef.current,
        })
        if (changed) {
          renderPreview()
          setHasEdits(true)
          onAnnounce(
            edgeDetect
              ? `Smart lasso ${brushAction} applied inside selection`
              : `Lasso ${brushAction} filled inside selection`,
          )
        } else {
          // No matching region found; drop the no-op snapshot
          undoStackRef.current.pop()
          syncHistoryState()
        }
      }
    }
  }

  function handlePointerLeave() {
    setCursorPos((prev) => ({ ...prev, visible: false }))
    if (!isDrawingRef.current) {
      lastPointerRef.current = null
    }
  }

  const isTransparent = background.kind === 'transparent'
  const isWhite = background.kind === 'color' && background.hex === '#FFFFFF'
  const isBlack = background.kind === 'color' && background.hex === '#000000'
  const isCustom =
    background.kind === 'color' && background.hex !== '#FFFFFF' && background.hex !== '#000000'

  const backdropStyle =
    background.kind === 'color' ? { backgroundColor: background.hex } : undefined

  function selectTransparent() {
    setBackground({ kind: 'transparent' })
    onAnnounce('Preview background set to transparent')
  }

  function selectPresetHex(hex: string, label: string) {
    setBackground({ kind: 'color', hex })
    onAnnounce(`Preview background set to ${label}`)
  }

  function handleColorPickerChange(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.value.toUpperCase()
    setCustomHex(next)
    setHexDraft(next)
    setBackground({ kind: 'color', hex: next })
  }

  function handleHexInputChange(event: ChangeEvent<HTMLInputElement>) {
    const raw = event.target.value
    setHexDraft(raw)
    const normalized = normalizeHex(raw)
    if (normalized) {
      setCustomHex(normalized)
      setBackground({ kind: 'color', hex: normalized })
    }
  }

  function handleHexInputBlur() {
    const normalized = normalizeHex(hexDraft)
    if (normalized) {
      setHexDraft(normalized)
      setCustomHex(normalized)
    } else {
      setHexDraft(customHex)
    }
  }

  async function handleDownload() {
    if (isExporting) return
    setIsExporting(true)
    try {
      const savedName = await downloadEditedPng({
        originalImg,
        maskCanvas: maskCanvasRef.current,
        originalName: filename,
        background,
      })
      onAnnounce(`Downloaded full-resolution PNG: ${savedName}`)
    } catch {
      onAnnounce('Export failed. Please try downloading again.')
    } finally {
      setIsExporting(false)
    }
  }

  const secondsText = durationMs !== null ? `${(durationMs / 1000).toFixed(1)}s` : null
  const engineLabel = engine === 'webgpu' ? 'WebGPU' : engine === 'wasm' ? 'WASM' : null

  const lassoPointsAttr = lassoPreview
    ? lassoPreview.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
    : ''

  const brushBadgeLabel =
    brushShape === 'lasso'
      ? edgeDetect
        ? brushAction === 'restore'
          ? 'Circle area to smart-restore'
          : 'Circle area to smart-erase'
        : brushAction === 'restore'
          ? 'Lasso shape to restore'
          : 'Lasso shape to erase'
      : edgeDetect
        ? brushAction === 'restore'
          ? 'Smart brush: restore'
          : 'Smart brush: erase'
        : brushAction === 'restore'
          ? 'Paint to restore'
          : 'Paint to erase'

  return (
    <section className="fade-up mx-auto flex w-full max-w-5xl flex-1 flex-col items-center justify-center gap-2.5 px-5 py-3.5 sm:px-8 sm:py-4">
      {/* Row 1: Mode Switcher + History (Circle / Brush modes) or Metadata (Compare mode) */}
      <div className="flex w-full max-w-[960px] flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Editor mode"
          className="inline-flex shrink-0 items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 shadow-xs select-none"
        >
          <button
            type="button"
            id="mode-compare-btn"
            aria-pressed={mode === 'compare'}
            onClick={() => {
              if (circlePhase === 'working') cancelCircleRemove()
              setMode('compare')
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
              mode === 'compare'
                ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <SplitSquareHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            Compare
          </button>
          <button
            type="button"
            id="mode-circle-btn"
            aria-pressed={mode === 'circle'}
            onClick={() => {
              setMode('circle')
              onAnnounce('Circle to Remove active. Roughly circle any area to remove while keeping the object.')
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
              mode === 'circle'
                ? 'bg-indigo-600 text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <WandSparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Circle to Remove
          </button>
          <button
            type="button"
            id="mode-brush-btn"
            aria-pressed={mode === 'brush'}
            onClick={() => {
              if (circlePhase === 'working') cancelCircleRemove()
              setMode('brush')
              onAnnounce('Touch-up mode active. Use Brush or Lasso to restore or erase.')
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
              mode === 'brush'
                ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Brush className="h-3.5 w-3.5" aria-hidden="true" />
            Restore / Erase
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-[var(--text-muted)]">
          {naturalWidth > 0 && naturalHeight > 0 && (
            <span className={mode !== 'compare' ? 'hidden md:inline' : 'hidden sm:inline'}>
              {naturalWidth} × {naturalHeight} px
              {secondsText ? ` · ${secondsText}` : ''}
              {engineLabel ? ` · ${engineLabel}` : ''}
            </span>
          )}
          {hasEdits && (
            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
              Edited
            </span>
          )}

          {/* Compact Zoom & Pan controls (available in all modes) */}
          <div
            role="group"
            aria-label="Zoom and pan controls"
            className="inline-flex items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 shadow-xs select-none"
          >
            <button
              type="button"
              id="zoom-out-btn"
              onClick={handleZoomOut}
              disabled={zoom <= MIN_ZOOM}
              aria-label="Zoom out"
              title="Zoom out (-)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              id="zoom-reset-btn"
              onClick={handleResetZoom}
              disabled={zoom <= MIN_ZOOM}
              aria-label={`Current zoom ${Math.round(zoom * 100)} percent. Click to fit.`}
              title="Reset zoom to fit (0)"
              className="inline-flex h-7 min-w-[3.1rem] items-center justify-center rounded-lg px-1.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-70"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              id="zoom-in-btn"
              onClick={handleZoomIn}
              disabled={zoom >= MAX_ZOOM}
              aria-label="Zoom in"
              title="Zoom in (+ or scroll)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              id="zoom-pan-btn"
              aria-pressed={panToolActive && zoom > 1}
              onClick={() => setPanToolActive((prev) => !prev)}
              disabled={zoom <= MIN_ZOOM}
              aria-label="Pan zoomed image"
              title="Pan image (or hold Space while dragging)"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors disabled:opacity-35 ${
                panToolActive && zoom > 1
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/40'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Hand className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {(mode === 'brush' || mode === 'circle') && (
            <div className="inline-flex items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 shadow-xs">
              <button
                type="button"
                id="brush-undo-btn"
                onClick={handleUndo}
                disabled={!canUndo || circlePhase === 'working'}
                aria-label="Undo edit"
                title="Undo (Ctrl+Z)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-35"
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                id="brush-redo-btn"
                onClick={handleRedo}
                disabled={!canRedo || circlePhase === 'working'}
                aria-label="Redo edit"
                title="Redo (Ctrl+Y)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-35"
              >
                <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              {mode === 'circle' && (
                <button
                  type="button"
                  id="circle-restore-full-btn"
                  onClick={handleRestoreFullPhoto}
                  disabled={circlePhase === 'working'}
                  aria-label="Restore full original photo"
                  title="Restore full original photo to start circling from scratch"
                  className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-35"
                >
                  <ImageIcon className="h-3 w-3" aria-hidden="true" />
                  <span className="hidden md:inline">Full photo</span>
                </button>
              )}
              <button
                type="button"
                id="brush-reset-btn"
                onClick={handleResetMask}
                disabled={!hasEdits || circlePhase === 'working'}
                aria-label="Reset edits to AI cutout"
                title="Reset all edits back to AI cutout"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-35"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Main Interactive Stage (Outer wrapper keeps slider handle unclipped!) */}
      <div className="flex w-full justify-center">
        <div
          className={`compare-stage-outer relative rounded-[19px] ${
            mode === 'circle' && circlePhase === 'working'
              ? 'selection-glow-frame'
              : 'p-[3px]'
          }`}
          style={{
            aspectRatio,
            width: `min(100%, 860px, calc(${mode !== 'compare' ? '50vh' : '58vh'} * ${ratio.toFixed(4)}))`,
          }}
        >
          <div
            ref={stageRef}
            id="compare-preview-stage"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={handlePointerLeave}
            className={`relative h-full w-full overflow-hidden rounded-2xl border select-none ${
              mode === 'circle' && circlePhase === 'working'
                ? 'border-transparent'
                : 'border-[var(--border-subtle)] shadow-[0_1px_3px_rgb(0_0_0/0.06),0_16px_40px_rgb(0_0_0/0.09)]'
            } ${
              zoom > 1 && (panToolActive || isSpaceDown || isPanning)
                ? isPanning
                  ? 'cursor-grabbing touch-none'
                  : 'cursor-grab touch-none'
                : mode === 'circle'
                  ? circlePhase === 'working'
                    ? 'cursor-progress touch-none'
                    : 'cursor-none touch-none'
                  : mode === 'brush'
                    ? brushShape === 'lasso'
                      ? 'cursor-crosshair touch-none'
                      : 'cursor-none touch-none'
                    : ''
            }`}
          >
            {/* Transformed Zoom/Pan content layer */}
            <div
              className={`absolute inset-0 origin-top-left ${
                isTransparent ? 'checkerboard' : ''
              }`}
              style={{
                ...backdropStyle,
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                willChange: zoom > 1 ? 'transform' : undefined,
              }}
            >
              {/* Ghost original guide in Circle / Brush modes so missing areas stay visible */}
              {(mode === 'brush' || mode === 'circle') && showGuide && (
                <img
                  src={originalUrl}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className={`pointer-events-none absolute inset-0 h-full w-full object-cover ${
                    mode === 'circle' ? 'opacity-22' : 'opacity-30'
                  }`}
                />
              )}

              {/* Live masked cutout canvas (updates at 60fps during edits) */}
              <canvas
                ref={previewCanvasRef}
                id="cutout-result-canvas"
                role="img"
                aria-label="Image with background removed"
                className="pointer-events-none absolute inset-0 h-full w-full"
              />

              {/* Smart-detected blue-violet diagonal striped removal overlay */}
              <canvas
                ref={selectionOverlayRef}
                aria-hidden="true"
                className={`pointer-events-none absolute inset-0 h-full w-full transition-opacity duration-200 ${
                  hasSelectionOverlay ? 'opacity-100' : 'opacity-0'
                }`}
              />

              {/* Before layer shown only in Compare mode */}
              {mode === 'compare' && (
                <img
                  id="original-source-image"
                  src={originalUrl}
                  alt="Original image"
                  draggable={false}
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                  style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
                />
              )}

              {/* Thick blue-violet diagonal-striped ribbon stroke while circling */}
              {mode === 'circle' && lassoPreview && lassoPreview.points.length >= 2 && (
                <svg
                  aria-hidden="true"
                  viewBox={`0 0 ${lassoPreview.width} ${lassoPreview.height}`}
                  className="pointer-events-none absolute inset-0 h-full w-full"
                >
                  <defs>
                    <pattern
                      id={stripePatternId}
                      width={18 / zoom}
                      height={18 / zoom}
                      patternUnits="userSpaceOnUse"
                      patternTransform="rotate(45)"
                    >
                      <rect width={18 / zoom} height={18 / zoom} fill="rgba(79, 114, 248, 0.56)" />
                      <rect width={7 / zoom} height={18 / zoom} fill="rgba(165, 206, 255, 0.72)" />
                    </pattern>
                  </defs>
                  <polygon
                    points={lassoPointsAttr}
                    fill="rgba(99, 102, 241, 0.14)"
                    stroke="none"
                  />
                  <polyline
                    points={lassoPointsAttr}
                    fill="none"
                    stroke={`url(#${stripePatternId})`}
                    strokeWidth={circleBrushSize / zoom}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}

              {/* Live Lasso Polygon Preview Overlay (Restore / Erase mode) */}
              {mode === 'brush' && lassoPreview && lassoPreview.points.length >= 2 && (
                <svg
                  aria-hidden="true"
                  viewBox={`0 0 ${lassoPreview.width} ${lassoPreview.height}`}
                  className="pointer-events-none absolute inset-0 h-full w-full"
                >
                  <polygon
                    points={lassoPointsAttr}
                    fill={
                      brushAction === 'restore'
                        ? 'rgba(20, 184, 166, 0.2)'
                        : 'rgba(244, 63, 94, 0.22)'
                    }
                    stroke={brushAction === 'restore' ? '#2dd4bf' : '#fb7185'}
                    strokeWidth={2 / zoom}
                    strokeDasharray={`${6 / zoom} ${4 / zoom}`}
                    strokeLinejoin="round"
                  />
                </svg>
              )}

              {/* Vertical divider line clipped inside stage rounded corners */}
              {mode === 'compare' && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 w-px bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.18)]"
                  style={{ left: `${splitPos}%`, transform: 'translateX(-50%)', width: `${1 / zoom}px` }}
                />
              )}
            </div>

            {/* Corner labels in Compare mode (un-zoomed UI layer) */}
            {mode === 'compare' && (
              <>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-3.5 left-3.5 rounded-full bg-zinc-900/72 px-2.5 py-1 text-[11px] font-medium tracking-wide text-white backdrop-blur-sm transition-opacity duration-150 ${
                    splitPos < 16 ? 'opacity-0' : 'opacity-100'
                  }`}
                >
                  Original
                </span>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-3.5 right-3.5 rounded-full bg-zinc-900/72 px-2.5 py-1 text-[11px] font-medium tracking-wide text-white backdrop-blur-sm transition-opacity duration-150 ${
                    splitPos > 84 ? 'opacity-0' : 'opacity-100'
                  }`}
                >
                  Cutout
                </span>
              </>
            )}

            {/* Live mode badge in Touch-Up mode */}
            {mode === 'brush' && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute top-3 left-3 rounded-full px-2.5 py-1 text-[11px] font-medium text-white shadow-sm backdrop-blur-sm ${
                  brushAction === 'restore' ? 'bg-teal-700/85' : 'bg-rose-700/85'
                }`}
              >
                {brushBadgeLabel}
              </span>
            )}

            {/* Subtle top hint badge in Circle to Remove mode */}
            {mode === 'circle' && circlePhase === 'idle' && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-3 left-3 rounded-full bg-zinc-900/72 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm backdrop-blur-sm"
              >
                {zoom > 1 && (panToolActive || isSpaceDown)
                  ? 'Drag to pan · Release to draw'
                  : 'Circle area to remove roughly'}
              </span>
            )}

            {/* Live zoom badge when zoomed in */}
            {zoom > 1 && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-3 right-3 rounded-full bg-zinc-900/72 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white backdrop-blur-sm"
              >
                {Math.round(zoom * 100)}%
              </span>
            )}

            {/* Live circular brush cursor preview in Circle to Remove mode (screen-space accurate) */}
            {mode === 'circle' &&
              circlePhase !== 'working' &&
              !(zoom > 1 && (panToolActive || isSpaceDown || isPanning)) &&
              cursorPos.visible && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute rounded-full border-2 border-indigo-300 bg-indigo-400/20 shadow-[0_0_0_1px_rgb(0_0_0/0.32)]"
                  style={{
                    width: circleBrushSize,
                    height: circleBrushSize,
                    left: cursorPos.x,
                    top: cursorPos.y,
                    transform: 'translate(-50%, -50%)',
                  }}
                />
              )}

            {/* Live circular brush cursor preview (exact radius * 2 diameter in screen px) */}
            {mode === 'brush' &&
              brushShape === 'brush' &&
              !(zoom > 1 && (panToolActive || isSpaceDown || isPanning)) &&
              cursorPos.visible && (
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute rounded-full border-2 shadow-[0_0_0_1px_rgb(0_0_0/0.35)] ${
                    brushAction === 'restore'
                      ? 'border-teal-300 bg-teal-400/15'
                      : 'border-rose-300 bg-rose-400/15'
                  }`}
                  style={{
                    width: brushRadius * 2,
                    height: brushRadius * 2,
                    left: cursorPos.x,
                    top: cursorPos.y,
                    transform: 'translate(-50%, -50%)',
                  }}
                />
              )}

            {/* Floating "Working on your selection..." pill with Cancel button */}
            {mode === 'circle' && circlePhase === 'working' && (
              <div
                role="status"
                aria-live="polite"
                className="absolute inset-x-4 bottom-4 z-30 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl border border-white/12 bg-zinc-900/90 px-4 py-2.5 text-sm text-zinc-100 shadow-2xl backdrop-blur-md"
              >
                <span className="flex items-center gap-2.5 truncate font-medium">
                  <span
                    aria-hidden="true"
                    className="selection-pulse-dot h-2.5 w-2.5 shrink-0 rounded-full bg-gradient-to-tr from-sky-400 to-purple-400"
                  />
                  Working on your selection…
                </span>
                <button
                  type="button"
                  id="circle-cancel-btn"
                  onClick={cancelCircleRemove}
                  className="shrink-0 rounded-lg bg-zinc-700/90 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
                >
                  Cancel
                </button>
              </div>
            )}

            {/* Confirmation toast with instant Undo after removal */}
            {mode === 'circle' && circlePhase === 'idle' && removalToast && (
              <div
                role="status"
                className="fade-up absolute inset-x-4 bottom-4 z-30 mx-auto flex w-fit max-w-md items-center gap-2.5 rounded-xl border border-white/12 bg-zinc-900/88 px-3.5 py-2 text-xs font-medium text-zinc-100 shadow-xl backdrop-blur-md"
              >
                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>{removalToast}</span>
                <button
                  type="button"
                  onClick={() => {
                    handleUndo()
                    setRemovalToast(null)
                  }}
                  className="ml-1 rounded-md bg-white/14 px-2 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-white/24"
                >
                  Undo
                </button>
                <button
                  type="button"
                  aria-label="Dismiss message"
                  onClick={() => setRemovalToast(null)}
                  className="rounded p-0.5 text-zinc-400 transition-colors hover:text-white"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          {/* Unclipped circular drag handle rendered OUTSIDE overflow-hidden */}
          {mode === 'compare' && !(zoom > 1 && (panToolActive || isSpaceDown)) && (
            <>
              <div
                aria-hidden="true"
                className="compare-handle pointer-events-none absolute top-1/2 z-20 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[0_4px_14px_rgb(0_0_0/0.26)]"
                style={{ left: zoom > 1 ? `clamp(0px, calc(${pan.x}px + ${splitPos * zoom}%), 100%)` : `${splitPos}%` }}
              >
                <MoveHorizontal className="h-4 w-4 stroke-[2]" />
              </div>

              <label htmlFor={sliderId} className="sr-only">
                Before and after comparison position
              </label>
              <input
                id={sliderId}
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={splitPos}
                aria-valuetext={`${Math.round(splitPos)}% original, ${Math.round(100 - splitPos)}% cutout`}
                onChange={(e) => setSplitPos(Number(e.target.value))}
                className="compare-range absolute inset-0 z-10 h-full w-full"
              />
            </>
          )}
        </div>
      </div>

      {/* Row 2 (Circle to Remove Tool Strip) */}
      {mode === 'circle' && (
        <div
          role="group"
          aria-label="Circle to remove controls"
          className="flex w-full max-w-[960px] flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 shadow-xs select-none"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
              <WandSparkles className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            Remove objects
            <span className="hidden text-[11px] font-normal text-[var(--text-muted)] sm:inline">
              · keeps the subject safe
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3.5 sm:flex-nowrap">
            <label
              htmlFor={circleBrushId}
              className="inline-flex shrink-0 items-center gap-2 text-[11px] font-medium text-[var(--text-muted)]"
            >
              Brush size
              <input
                id={circleBrushId}
                type="range"
                min={16}
                max={96}
                step={1}
                value={circleBrushSize}
                onChange={(e) => setCircleBrushSize(Number(e.target.value))}
                className="brush-range !w-24"
              />
              <span className="w-6 text-right tabular-nums text-[var(--text-primary)]">
                {circleBrushSize}
              </span>
            </label>

            <label
              htmlFor={circleSensId}
              className="inline-flex shrink-0 items-center gap-2 text-[11px] font-medium text-[var(--text-muted)]"
              title="Lower protects the object more strictly; higher removes more aggressively near edges"
            >
              Edge snap
              <input
                id={circleSensId}
                type="range"
                min={0}
                max={100}
                step={5}
                value={circleSensitivity}
                onChange={(e) => setCircleSensitivity(Number(e.target.value))}
                className="brush-range !w-20"
              />
              <span className="w-7 text-right tabular-nums text-[var(--text-primary)]">
                {circleSensitivity}%
              </span>
            </label>

            <button
              type="button"
              id="circle-guide-btn"
              aria-pressed={showGuide}
              onClick={() => setShowGuide((g) => !g)}
              className={`inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                showGuide
                  ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="Show faint original photo behind erased areas"
            >
              {showGuide ? (
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Guide
            </button>
          </div>
        </div>
      )}

      {/* Row 2 (Brush / Lasso Tool Strip — shown only in Restore / Erase mode) */}
      {mode === 'brush' && (
        <div
          role="group"
          aria-label="Touch-up brush and lasso controls"
          className="flex w-full max-w-[960px] flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 shadow-xs select-none lg:flex-nowrap"
        >
          {/* Left group: Action (Restore/Erase) + Shape (Brush/Lasso) + Edge Detection */}
          <div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
            <button
              type="button"
              id="brush-restore-btn"
              aria-pressed={brushAction === 'restore'}
              onClick={() => setBrushAction('restore')}
              className={`inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                brushAction === 'restore'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/40'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="Bring back parts the AI accidentally removed"
            >
              <Brush className="h-3.5 w-3.5" aria-hidden="true" />
              Restore
            </button>

            <button
              type="button"
              id="brush-erase-btn"
              aria-pressed={brushAction === 'erase'}
              onClick={() => setBrushAction('erase')}
              className={`inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                brushAction === 'erase'
                  ? 'bg-[var(--error-bg)] text-[var(--error-icon)] ring-1 ring-[var(--error-border)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="Remove extra background parts the AI left behind"
            >
              <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
              Erase
            </button>

            <span className="mx-0.5 h-4 border-l border-[var(--border-subtle)]" aria-hidden="true" />

            <button
              type="button"
              id="shape-brush-btn"
              aria-pressed={brushShape === 'brush'}
              onClick={() => setBrushShape('brush')}
              className={`inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                brushShape === 'brush'
                  ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="Freehand circular brush"
            >
              Brush
            </button>

            <button
              type="button"
              id="shape-lasso-btn"
              aria-pressed={brushShape === 'lasso'}
              onClick={() => setBrushShape('lasso')}
              className={`inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                brushShape === 'lasso'
                  ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="Draw a closed loop — fills everything inside (or only matching edges when Edges is ON)"
            >
              <Lasso className="h-3.5 w-3.5" aria-hidden="true" />
              Lasso
            </button>

            <span className="mx-0.5 h-4 border-l border-[var(--border-subtle)]" aria-hidden="true" />

            <button
              type="button"
              id="edge-detect-toggle-btn"
              aria-pressed={edgeDetect}
              onClick={() => {
                setEdgeDetect((prev) => {
                  const next = !prev
                  onAnnounce(next ? 'Smart edge detection turned on' : 'Smart edge detection turned off')
                  return next
                })
              }}
              className={`inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                edgeDetect
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/40'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="Auto-detect matching regions and stop at contrasting edges (turn off for manual painting)"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Edges {edgeDetect ? 'On' : 'Off'}
            </button>
          </div>

          {/* Right group: Radius slider + Softness / Tolerance slider + Guide */}
          <div className="flex flex-wrap items-center gap-2.5 sm:flex-nowrap">
            {brushShape === 'brush' && (
              <label
                htmlFor={brushRadiusId}
                className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]"
              >
                Radius
                <input
                  id={brushRadiusId}
                  type="range"
                  min={4}
                  max={120}
                  step={1}
                  value={brushRadius}
                  onChange={(e) => setBrushRadius(Number(e.target.value))}
                  className="brush-range !w-18"
                />
                <span className="w-7 text-right tabular-nums text-[var(--text-secondary)]">
                  {brushRadius}px
                </span>
              </label>
            )}

            {edgeDetect ? (
              <label
                htmlFor={edgeTolId}
                className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]"
                title="How strictly edge detection stays within similar colors (lower = tighter edges)"
              >
                Tol
                <input
                  id={edgeTolId}
                  type="range"
                  min={8}
                  max={60}
                  step={1}
                  value={edgeTolerance}
                  onChange={(e) => setEdgeTolerance(Number(e.target.value))}
                  className="brush-range !w-14"
                />
                <span className="w-5 text-right tabular-nums text-[var(--text-secondary)]">
                  {edgeTolerance}
                </span>
              </label>
            ) : (
              <label
                htmlFor={brushSoftnessId}
                className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]"
              >
                Soft
                <input
                  id={brushSoftnessId}
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={brushSoftness}
                  onChange={(e) => setBrushSoftness(Number(e.target.value))}
                  className="brush-range !w-14"
                />
                <span className="w-6 text-right tabular-nums text-[var(--text-secondary)]">
                  {brushSoftness}%
                </span>
              </label>
            )}

            <button
              type="button"
              id="brush-guide-btn"
              aria-pressed={showGuide}
              onClick={() => setShowGuide((g) => !g)}
              className={`inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                showGuide
                  ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
              }`}
              title="Show faint original photo behind erased areas"
            >
              {showGuide ? (
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Guide
            </button>
          </div>
        </div>
      )}

      {/* Row 3: Backdrop & Export Studio Toolbar */}
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="Preview background and export controls"
        aria-controls="compare-preview-stage"
        {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
        className="studio-toolbar flex w-full max-w-[960px] flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 shadow-[0_1px_3px_rgb(0_0_0/0.05)] select-none lg:flex-nowrap"
      >
        {/* Background Color Group */}
        <div
          role="group"
          aria-label="Preview background"
          className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap"
        >
          <span className="mr-1 text-xs font-medium text-[var(--text-muted)]">Backdrop</span>

          <button
            type="button"
            id="bg-toggle-transparent"
            aria-pressed={isTransparent}
            aria-label="Transparent background"
            title="Transparent checkerboard"
            onClick={selectTransparent}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
          >
            <span
              aria-hidden="true"
              className="checkerboard-sm h-3.5 w-3.5 rounded-full border border-[var(--border-strong)]"
            />
            Transparent
          </button>

          <button
            type="button"
            id="bg-toggle-white"
            aria-pressed={isWhite}
            aria-label="White background"
            title="Solid white (#FFFFFF)"
            onClick={() => selectPresetHex('#FFFFFF', 'white')}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
          >
            <span
              aria-hidden="true"
              className="h-3.5 w-3.5 rounded-full border border-zinc-300 bg-white"
            />
            White
          </button>

          <button
            type="button"
            id="bg-toggle-black"
            aria-pressed={isBlack}
            aria-label="Black background"
            title="Solid black (#000000)"
            onClick={() => selectPresetHex('#000000', 'black')}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
          >
            <span
              aria-hidden="true"
              className="h-3.5 w-3.5 rounded-full border border-zinc-500 bg-zinc-950"
            />
            Black
          </button>

          {/* Custom Hex Color Picker */}
          <div
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2 transition-colors ${
              isCustom
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 shadow-[0_0_0_2px_var(--accent-soft)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
            }`}
          >
            <label htmlFor={colorInputId} className="sr-only">
              Pick custom background color
            </label>
            <input
              id={colorInputId}
              type="color"
              value={customHex}
              onChange={handleColorPickerChange}
              title="Choose a custom background color"
              className="swatch-color-input h-3.5 w-3.5 shrink-0 cursor-pointer rounded-full border border-[var(--border-strong)]"
            />
            <label htmlFor={hexInputId} className="sr-only">
              Custom background hex code
            </label>
            <input
              id={hexInputId}
              type="text"
              value={hexDraft}
              onChange={handleHexInputChange}
              onBlur={handleHexInputBlur}
              maxLength={7}
              spellCheck={false}
              autoComplete="off"
              aria-label="Custom background hex color"
              className="w-[4.25rem] bg-transparent font-mono text-xs font-medium uppercase tracking-tight text-[var(--text-primary)] outline-none"
            />
          </div>
        </div>

        <span
          role="separator"
          aria-orientation="vertical"
          className="hidden h-5 shrink-0 border-l border-[var(--border-subtle)] lg:block"
        />

        {/* Export Actions Group */}
        <div role="group" aria-label="Export image" className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            id="editor-change-image-btn"
            onClick={onChangeImage}
            className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium whitespace-nowrap text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
          >
            <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
            Replace
          </button>

          <button
            type="button"
            id="download-png-btn"
            onClick={handleDownload}
            disabled={isExporting}
            className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--accent-ink)] shadow-xs transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60 sm:text-sm"
          >
            <Download className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
            {isExporting ? 'Preparing…' : 'Download PNG'}
          </button>
        </div>
      </div>

      <p className="text-center text-xs text-[var(--text-muted)]">
        {mode === 'circle'
          ? 'Circle the area to remove roughly · Scroll or +/- to zoom · Space or Hand to pan · [ / ] for size · Ctrl+Z to undo.'
          : mode === 'brush'
            ? brushShape === 'lasso'
              ? edgeDetect
                ? 'Draw a rough loop around an area · Scroll or +/- to zoom · Space or Hand to pan · Ctrl+Z to undo.'
                : 'Draw any closed loop to fill inside · Scroll or +/- to zoom · Space or Hand to pan · Ctrl+Z to undo.'
              : 'Drag to paint · Scroll or +/- to zoom · Space or Hand to pan · [ / ] for Radius · Ctrl+Z to undo.'
            : isTransparent
              ? 'Drag slider to compare · Scroll or +/- to zoom · Use Circle to Remove or Restore / Erase to clean edges.'
              : `Drag slider to compare · Scroll or +/- to zoom · Exports PNG on ${background.hex}.`}
      </p>
    </section>
  )
}
