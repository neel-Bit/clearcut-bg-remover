import { Lock, RotateCcw } from 'lucide-react'

interface HeaderProps {
  showReset: boolean
  onReset: () => void
}

export function Header({ showReset, onReset }: HeaderProps) {
  return (
    <header className="w-full border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 backdrop-blur-sm">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
        <button
          type="button"
          onClick={onReset}
          className="group flex items-center gap-2.5 rounded-lg py-1 pr-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          aria-label="Clearcut home"
        >
          <span
            aria-hidden="true"
            className="grid h-8 w-8 shrink-0 grid-cols-2 grid-rows-2 overflow-hidden rounded-lg border border-[var(--text-primary)]/15 bg-[var(--text-primary)] p-1 transition-transform duration-200 group-hover:scale-105"
          >
            <span className="rounded-[2px] bg-white/30" />
            <span className="rounded-[2px] bg-white" />
            <span className="rounded-[2px] bg-white" />
            <span className="rounded-[2px] bg-white/30" />
          </span>
          <span className="text-[1.0625rem] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Clearcut
          </span>
        </button>

        <div className="flex items-center gap-3">
          <span className="hidden items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] sm:inline-flex">
            <Lock className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            100% private · stays on your device
          </span>

          {showReset && (
            <button
              type="button"
              id="header-new-image-btn"
              onClick={onReset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-xs transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              New image
            </button>
          )}
        </div>
      </div>
    </header>
  )
}
