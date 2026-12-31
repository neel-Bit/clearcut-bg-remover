import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { AlertCircle, ClipboardPaste, Upload } from 'lucide-react'
import { SAMPLE_IMAGES } from '../data/samples'
import type { SampleImage } from '../types/worker'

interface UploadViewProps {
  errorMessage: string | null
  onFileSelected: (file: File) => void
  onSampleSelected: (sample: SampleImage) => void
  onDismissError: () => void
}

export function UploadView({
  errorMessage,
  onFileSelected,
  onSampleSelected,
  onDismissError,
}: UploadViewProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [isDragging, setIsDragging] = useState(false)

  function handleFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) onFileSelected(file)
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(true)
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (!isDragging) setIsDragging(true)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setIsDragging(false)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(false)
    const file = event.dataTransfer.files?.[0]
    if (file) onFileSelected(file)
  }

  return (
    <section className="fade-up mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center px-5 py-10 sm:px-8 sm:py-14">
      <div className="mb-8 text-center">
        <h1 className="text-3xl font-semibold tracking-[-0.03em] text-[var(--text-primary)] sm:text-[2.65rem] sm:leading-[1.12]">
          Remove image backgrounds.
        </h1>
        <p className="mx-auto mt-3 max-w-lg text-[0.975rem] leading-relaxed text-[var(--text-secondary)]">
          AI cutout runs directly inside your browser — no sign-up, no watermarks, and
          your photos never get uploaded anywhere.
        </p>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mb-5 flex w-full items-start justify-between gap-3 rounded-xl border border-[var(--error-border)] bg-[var(--error-bg)] px-4 py-3 text-sm text-[var(--error-text)]"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--error-icon)]"
              aria-hidden="true"
            />
            <p>{errorMessage}</p>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            className="shrink-0 rounded px-2 py-0.5 text-xs font-medium text-[var(--error-text)] hover:opacity-80"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Upload Dropzone */}
      <div
        id="upload-dropzone"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-all duration-200 sm:py-14 ${
          isDragging
            ? 'scale-[1.01] border-[var(--accent)] bg-[var(--accent-soft)]/70 shadow-sm'
            : 'border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[0_1px_3px_rgb(0_0_0/0.04),0_8px_24px_rgb(0_0_0/0.03)] hover:border-[var(--text-muted)]'
        }`}
      >
        <input
          ref={inputRef}
          id="file-picker-input"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          onChange={handleFileInputChange}
          tabIndex={-1}
        />

        <div
          className={`mb-5 flex h-14 w-14 items-center justify-center rounded-2xl transition-colors ${
            isDragging
              ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
              : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
          }`}
          aria-hidden="true"
        >
          <Upload className="h-6 w-6 stroke-[1.75]" />
        </div>

        <p className="text-lg font-medium tracking-[-0.015em] text-[var(--text-primary)]">
          {isDragging ? 'Drop your photo to begin' : 'Drop an image here'}
        </p>
        <p className="mt-1.5 text-sm text-[var(--text-muted)]">
          Supports PNG, JPG, and WebP · Full original resolution preserved
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            id="choose-image-btn"
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-ink)] shadow-xs transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            Choose image
          </button>

          <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)]">
            <ClipboardPaste className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
            or paste with
            <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-sans text-[11px] font-semibold text-[var(--text-primary)]">
              Ctrl+V
            </kbd>
          </span>
        </div>
      </div>

      {/* Built-in Sample Images */}
      <div className="mt-9 w-full">
        <div className="mb-3.5 flex items-center justify-center gap-3">
          <span className="h-px flex-1 bg-[var(--border-subtle)]" aria-hidden="true" />
          <span className="text-xs font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
            Or try a sample photo
          </span>
          <span className="h-px flex-1 bg-[var(--border-subtle)]" aria-hidden="true" />
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          {SAMPLE_IMAGES.map((sample) => (
            <button
              key={sample.id}
              type="button"
              id={`sample-btn-${sample.id}`}
              onClick={() => onSampleSelected(sample)}
              className="group flex items-center gap-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-left shadow-[0_1px_2px_rgb(0_0_0/0.03)] transition-all duration-150 hover:border-[var(--border-strong)] hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <span className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-subtle)]">
                <img
                  src={sample.url}
                  alt={sample.name}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  loading="eager"
                />
              </span>
              <span className="min-w-0 flex-1 pr-2">
                <span className="block text-sm font-medium text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                  {sample.name}
                </span>
                <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                  {sample.caption}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
