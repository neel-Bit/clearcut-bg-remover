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
  Download,
  Eraser,
  Eye,
  EyeOff,
  ImagePlus,
  Lasso,
  MoveHorizontal,
  Redo2,
  RotateCcw,
  Sparkles,
  SplitSquareHorizontal,
  Undo2,
} from 'lucide-react'
import type { BackgroundPreset, InferenceEngine } from '../types/worker'
import { downloadEditedPng, normalizeHex } from '../utils/exportPng'
import {
  applyLassoToMask,
  compositeCutoutToCanvas,
  extractSourceImageData,
  paintMaskStroke,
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

type EditorMode = 'compare' | 'brush'
type BrushAction = 'restore' | 'erase'
type BrushShape = 'brush' | 'lasso'

const DEFAULT_CUSTOM_HEX = '#0F766E'
const MAX_HISTORY = 14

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

  const stageRef = useRef<HTMLDivElement | null>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null)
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

  const [mode, setMode] = useState<EditorMode>('compare')
  const [brushAction, setBrushAction] = useState<BrushAction>('restore')
  const [brushShape, setBrushShape] = useState<BrushShape>('brush')
  const [brushRadius, setBrushRadius] = useState(24) // display px radius (diameter = 2 * radius)
  const [brushSoftness, setBrushSoftness] = useState(35) // 0..100
  const [edgeDetect, setEdgeDetect] = useState(true)
  const [edgeTolerance, setEdgeTolerance] = useState(30) // 8..60
  const [showGuide, setShowGuide] = useState(true)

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

  const handleResetMask = useCallback(() => {
    if (!initialAlphaRef.current) return
    pushUndoSnapshot()
    restoreMaskAlpha(maskCanvasRef.current, initialAlphaRef.current)
    renderPreview()
    setHasEdits(false)
    onAnnounce('Reset mask back to original AI cutout')
  }, [onAnnounce, pushUndoSnapshot, renderPreview])

  // Keyboard shortcuts when Brush/Lasso mode is active (Undo/Redo + [ ] radius)
  useEffect(() => {
    if (mode !== 'brush') return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return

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
        setBrushRadius((r) => Math.max(4, r - 4))
      } else if (event.key === ']') {
        event.preventDefault()
        setBrushRadius((r) => Math.min(120, r + 4))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleRedo, handleUndo, mode])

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
    const displayX = Math.max(0, Math.min(rect.width, event.clientX - rect.left))
    const displayY = Math.max(0, Math.min(rect.height, event.clientY - rect.top))
    const scaleX = maskCanvas.width / rect.width
    const scaleY = maskCanvas.height / rect.height
    return {
      rectWidth: rect.width,
      rectHeight: rect.height,
      displayX,
      displayY,
      canvasX: displayX * scaleX,
      canvasY: displayY * scaleY,
      canvasRadius: brushRadius * scaleX,
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (mode !== 'brush' || event.button !== 0) return
    const coords = getCanvasCoords(event)
    const ctx = maskCanvasRef.current.getContext('2d', { willReadFrequently: true })
    if (!coords || !ctx) return

    event.currentTarget.setPointerCapture(event.pointerId)
    isDrawingRef.current = true
    setCursorPos({ x: coords.displayX, y: coords.displayY, visible: true })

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
    if (mode !== 'brush') return
    const coords = getCanvasCoords(event)
    if (!coords) return

    setCursorPos({ x: coords.displayX, y: coords.displayY, visible: true })

    if (!isDrawingRef.current) return

    if (brushShape === 'lasso') {
      const pts = lassoPointsRef.current
      const last = pts[pts.length - 1]
      if (!last || Math.hypot(coords.displayX - last.x, coords.displayY - last.y) >= 4) {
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
    if (!isDrawingRef.current) return
    isDrawingRef.current = false
    lastPointerRef.current = null
    strokeSeedRef.current = null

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
      {/* Row 1: Mode Switcher + History (Brush mode) or Metadata (Compare mode) */}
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
            onClick={() => setMode('compare')}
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
            id="mode-brush-btn"
            aria-pressed={mode === 'brush'}
            onClick={() => {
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

        <div className="flex items-center gap-2 text-xs tabular-nums text-[var(--text-muted)]">
          {naturalWidth > 0 && naturalHeight > 0 && (
            <span className={mode === 'brush' ? 'hidden sm:inline' : 'inline'}>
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

          {mode === 'brush' && (
            <div className="ml-1 inline-flex items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 shadow-xs">
              <button
                type="button"
                id="brush-undo-btn"
                onClick={handleUndo}
                disabled={!canUndo}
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
                disabled={!canRedo}
                aria-label="Redo edit"
                title="Redo (Ctrl+Y)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-35"
              >
                <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                id="brush-reset-btn"
                onClick={handleResetMask}
                disabled={!hasEdits}
                aria-label="Reset edits to AI cutout"
                title="Reset all brush & lasso edits"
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
          className="compare-stage-outer relative"
          style={{
            aspectRatio,
            width: `min(100%, 860px, calc(${mode === 'brush' ? '50vh' : '58vh'} * ${ratio.toFixed(4)}))`,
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
            className={`relative h-full w-full overflow-hidden rounded-2xl border border-[var(--border-subtle)] shadow-[0_1px_3px_rgb(0_0_0/0.06),0_16px_40px_rgb(0_0_0/0.09)] select-none ${
              isTransparent ? 'checkerboard' : ''
            } ${
              mode === 'brush'
                ? brushShape === 'lasso'
                  ? 'cursor-crosshair touch-none'
                  : 'cursor-none touch-none'
                : ''
            }`}
            style={backdropStyle}
          >
            {/* Ghost original guide in Brush/Lasso mode so missing areas are visible */}
            {mode === 'brush' && showGuide && (
              <img
                src={originalUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30"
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

            {/* Corner labels in Compare mode */}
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

            {/* Live Lasso Polygon Preview Overlay */}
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
                  strokeWidth={2}
                  strokeDasharray="6 4"
                  strokeLinejoin="round"
                />
              </svg>
            )}

            {/* Live circular brush cursor preview (exact radius * 2 diameter) */}
            {mode === 'brush' && brushShape === 'brush' && cursorPos.visible && (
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

            {/* Vertical divider line clipped inside stage rounded corners */}
            {mode === 'compare' && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-px bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.18)]"
                style={{ left: `${splitPos}%`, transform: 'translateX(-50%)' }}
              />
            )}
          </div>

          {/* Unclipped circular drag handle rendered OUTSIDE overflow-hidden */}
          {mode === 'compare' && (
            <>
              <div
                aria-hidden="true"
                className="compare-handle pointer-events-none absolute top-1/2 z-20 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[0_4px_14px_rgb(0_0_0/0.26)]"
                style={{ left: `${splitPos}%` }}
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
        {mode === 'brush'
          ? brushShape === 'lasso'
            ? edgeDetect
              ? 'Draw a rough loop around an area (e.g. trees behind the dog) — Edges On keeps contrasting parts safe.'
              : 'Draw any closed loop to fill everything inside · Toggle Edges On for smart color detection · Ctrl+Z to undo.'
            : 'Drag to paint · Use [ or ] for Radius · Toggle Edges Off for manual strokes · Ctrl+Z to undo.'
          : isTransparent
            ? 'Drag slider to compare, or switch to Restore / Erase for Brush, Lasso, and smart Edges. Exports lossless PNG.'
            : `Drag slider to compare, or switch to Restore / Erase for Brush, Lasso, and smart Edges. Exports PNG on ${background.hex}.`}
      </p>
    </section>
  )
}
