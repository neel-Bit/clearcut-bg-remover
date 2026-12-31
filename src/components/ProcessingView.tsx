import { AlertCircle, CheckCircle2, Download, Sparkles, X } from 'lucide-react'
import type { ProcessingStage } from '../types/worker'

interface ProcessingViewProps {
  originalUrl: string
  filename: string
  stage: ProcessingStage
  percent: number | null
  detail: string
  errorMessage: string | null
  onCancel: () => void
  onRetry: () => void
  onChooseAnother: () => void
}

export function ProcessingView({
  originalUrl,
  filename,
  stage,
  percent,
  detail,
  errorMessage,
  onCancel,
  onRetry,
  onChooseAnother,
}: ProcessingViewProps) {
  const isDownloading = stage === 'downloading'
  const isError = Boolean(errorMessage)

  return (
    <section className="fade-up mx-auto flex w-full max-w-4xl flex-1 flex-col items-center justify-center px-5 py-8 sm:px-8">
      <div className="relative flex w-full max-w-3xl items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[0_1px_3px_rgb(0_0_0/0.04),0_12px_32px_rgb(0_0_0/0.05)]">
        {/* Softly dimmed preview image to preserve visual continuity */}
        <div className="relative flex h-[min(56vh,460px)] w-full items-center justify-center p-4 sm:p-6">
          <img
            src={originalUrl}
            alt={`Processing ${filename}`}
            className="max-h-full max-w-full rounded-xl object-contain opacity-35 blur-[2px] select-none"
          />
        </div>

        {/* Centered status card overlay */}
        <div className="absolute inset-0 flex items-center justify-center bg-[var(--bg-canvas)]/60 p-4 backdrop-blur-[2px]">
          {isError ? (
            <div
              role="alert"
              className="w-full max-w-md rounded-2xl border border-[var(--error-border)] bg-[var(--bg-surface)] p-6 text-center shadow-lg"
            >
              <div className="mx-auto mb-3.5 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--error-bg)] text-[var(--error-icon)]">
                <AlertCircle className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="text-lg font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                Could not process image
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
                {errorMessage}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={onRetry}
                  className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                >
                  Try again
                </button>
                <button
                  type="button"
                  onClick={onChooseAnother}
                  className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                >
                  Choose another image
                </button>
              </div>
            </div>
          ) : (
            <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-lg">
              {/* Two-stage step indicator */}
              <div className="mb-4 flex items-center gap-2 text-xs font-medium">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors ${
                    isDownloading
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  }`}
                >
                  {isDownloading ? (
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  1. AI model
                </span>
                <span className="h-px flex-1 bg-[var(--border-subtle)]" aria-hidden="true" />
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors ${
                    !isDownloading
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  2. Remove background
                </span>
              </div>

              <div className="flex items-baseline justify-between gap-4">
                <h2 className="text-[1.05rem] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  {isDownloading ? 'Downloading AI model' : 'Removing background'}
                </h2>
                <span className="text-sm font-semibold tabular-nums text-[var(--accent)]">
                  {percent !== null ? `${percent}%` : '…'}
                </span>
              </div>

              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {isDownloading
                  ? 'First-time setup only — your browser caches it for instant reuse.'
                  : 'Running privately on your device using WebAssembly.'}
              </p>

              {/* Semantic native <progress> bar */}
              <div className="mt-4">
                <label htmlFor="bg-removal-progress" className="sr-only">
                  {isDownloading ? 'Downloading AI model progress' : 'Removing background progress'}
                </label>
                <progress
                  id="bg-removal-progress"
                  className="studio-progress"
                  max={100}
                  {...(percent !== null ? { value: percent } : {})}
                />
              </div>

              <div className="mt-3 flex items-center justify-between gap-3 text-xs text-[var(--text-secondary)]">
                <span className="truncate tabular-nums">{detail}</span>
                <button
                  type="button"
                  onClick={onCancel}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
