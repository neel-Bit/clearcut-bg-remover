import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react'
import { Download, MoveHorizontal, ImagePlus } from 'lucide-react'
import type { BackgroundPreset } from '../types/worker'
import { downloadResultPng, normalizeHex } from '../utils/exportPng'

interface CompareEditorProps {
  originalUrl: string
  resultUrl: string
  resultBlob: Blob
  filename: string
  naturalWidth: number
  naturalHeight: number
  durationMs: number | null
  onChangeImage: () => void
  onAnnounce: (message: string) => void
}

const DEFAULT_CUSTOM_HEX = '#0F766E'

export function CompareEditor({
  originalUrl,
  resultUrl,
  resultBlob,
  filename,
  naturalWidth,
  naturalHeight,
  durationMs,
  onChangeImage,
  onAnnounce,
}: CompareEditorProps) {
  const sliderId = useId()
  const hexInputId = useId()
  const colorInputId = useId()
  const toolbarRef = useRef<HTMLDivElement | null>(null)

  // Start split slightly left of center so the cutout shines immediately
  const [splitPos, setSplitPos] = useState(32)
  const [background, setBackground] = useState<BackgroundPreset>({ kind: 'transparent' })
  const [customHex, setCustomHex] = useState(DEFAULT_CUSTOM_HEX)
  const [hexDraft, setHexDraft] = useState(DEFAULT_CUSTOM_HEX)
  const [isExporting, setIsExporting] = useState(false)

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

  const isTransparent = background.kind === 'transparent'
  const isWhite = background.kind === 'color' && background.hex === '#FFFFFF'
  const isBlack = background.kind === 'color' && background.hex === '#000000'
  const isCustom =
    background.kind === 'color' && background.hex !== '#FFFFFF' && background.hex !== '#000000'

  const backdropStyle =
    background.kind === 'color' ? { backgroundColor: background.hex } : undefined

  const ratio =
    naturalWidth > 0 && naturalHeight > 0 ? naturalWidth / naturalHeight : 4 / 3
  const aspectRatio =
    naturalWidth > 0 && naturalHeight > 0 ? `${naturalWidth} / ${naturalHeight}` : '4 / 3'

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
      const savedName = await downloadResultPng({
        resultBlob,
        resultUrl,
        originalName: filename,
        background,
        naturalWidth,
        naturalHeight,
      })
      onAnnounce(`Downloaded full-resolution PNG: ${savedName}`)
    } catch {
      onAnnounce('Export failed. Please try downloading again.')
    } finally {
      setIsExporting(false)
    }
  }

  const secondsText = durationMs !== null ? `${(durationMs / 1000).toFixed(1)}s` : null

  return (
    <section className="fade-up mx-auto flex w-full max-w-5xl flex-1 flex-col items-center justify-center gap-4 px-5 py-5 sm:px-8 sm:py-6">
      {/* Main Interactive Before / After Comparison Stage — strictly fits image aspect ratio */}
      <div className="flex w-full justify-center">
        <div
          id="compare-preview-stage"
          className={`compare-stage relative overflow-hidden rounded-2xl border border-[var(--border-subtle)] shadow-[0_1px_3px_rgb(0_0_0/0.04),0_16px_40px_rgb(0_0_0/0.06)] select-none ${
            isTransparent ? 'checkerboard' : ''
          }`}
          style={{
            ...backdropStyle,
            aspectRatio,
            width: `min(100%, 860px, calc(62vh * ${ratio.toFixed(4)}))`,
          }}
        >
          {/* After layer (Cutout on checkerboard or chosen background color) */}
          <img
            id="cutout-result-image"
            src={resultUrl}
            alt="Image with background removed"
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover"
          />

          {/* Before layer (Original image clipped from the right) */}
          <img
            id="original-source-image"
            src={originalUrl}
            alt="Original image"
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover"
            style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
          />

          {/* Corner labels — softly hide when divider nears the edge */}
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

          {/* Vertical divider line & draggable handle visual */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-px bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.18)]"
            style={{ left: `${splitPos}%`, transform: 'translateX(-50%)' }}
          >
            <div className="compare-handle absolute top-1/2 left-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-zinc-200 bg-white text-[var(--text-primary)] shadow-[0_4px_14px_rgb(0_0_0/0.22)]">
              <MoveHorizontal className="h-4 w-4 stroke-[2]" />
            </div>
          </div>

          {/* Native accessible range slider spanning the entire comparison canvas */}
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
        </div>
      </div>

      {/* Studio Control Toolbar */}
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="Preview background and export controls"
        aria-controls="compare-preview-stage"
        {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
        className="studio-toolbar flex w-full max-w-4xl flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-[0_1px_3px_rgb(0_0_0/0.04)] select-none lg:flex-nowrap"
      >
        {/* Background Color Group */}
        <div role="group" aria-label="Preview background" className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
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
              className="checkerboard-sm h-3.5 w-3.5 rounded-full border border-zinc-300"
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
              className="h-3.5 w-3.5 rounded-full border border-zinc-700 bg-zinc-950"
            />
            Black
          </button>

          {/* Custom Hex Color Picker */}
          <div
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2 transition-colors ${
              isCustom
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]/35 shadow-[0_0_0_2px_var(--accent-soft)]'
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
              className="swatch-color-input h-3.5 w-3.5 shrink-0 cursor-pointer rounded-full border border-zinc-300"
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
          {naturalWidth > 0 && naturalHeight > 0 && (
            <span className="hidden text-xs whitespace-nowrap tabular-nums text-[var(--text-muted)] xl:inline">
              {naturalWidth} × {naturalHeight}
              {secondsText ? ` · ${secondsText}` : ''}
            </span>
          )}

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
            className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-semibold whitespace-nowrap text-white shadow-xs transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60 sm:text-sm"
          >
            <Download className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
            {isExporting ? 'Preparing…' : 'Download PNG'}
          </button>
        </div>
      </div>

      <p className="text-center text-xs text-[var(--text-muted)]">
        {naturalWidth > 0 && naturalHeight > 0 && (
          <span className="font-medium tabular-nums text-[var(--text-secondary)] xl:hidden">
            {naturalWidth} × {naturalHeight} px{secondsText ? ` · ${secondsText}` : ''} —{' '}
          </span>
        )}
        Drag the slider (or use arrow keys) to compare.{' '}
        {isTransparent
          ? 'Exports lossless transparent PNG.'
          : `Exports PNG on ${background.hex}.`}{' '}
        Paste another image anytime with <kbd className="font-sans font-medium">Ctrl+V</kbd>.
      </p>
    </section>
  )
}
