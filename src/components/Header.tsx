import { useEffect } from 'react'
import { Lock, Moon, RotateCcw, Sun } from 'lucide-react'

interface HeaderProps {
  showReset: boolean
  onReset: () => void
  onAnnounce: (message: string) => void
}

function getSystemScheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function getMetaTag(): HTMLMetaElement | null {
  return document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
}

function applyScheme(value: 'light' | 'dark' | 'light dark'): void {
  const meta = getMetaTag()
  if (meta) {
    meta.content = value
  }
}

export function Header({ showReset, onReset, onAnnounce }: HeaderProps) {
  // Keep color scheme synced across open browser tabs
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== 'color-scheme') return
      const next = event.newValue
      if (next === 'light' || next === 'dark') {
        applyScheme(next)
      } else {
        applyScheme('light dark')
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  function handleToggleTheme() {
    const meta = getMetaTag()
    const currentOverride =
      meta?.content === 'light' || meta?.content === 'dark' ? meta.content : null
    const system = getSystemScheme()
    const rendered = currentOverride ?? system
    const target: 'light' | 'dark' = rendered === 'dark' ? 'light' : 'dark'

    try {
      if (target === system) {
        localStorage.removeItem('color-scheme')
        applyScheme('light dark')
      } else {
        localStorage.setItem('color-scheme', target)
        applyScheme(target)
      }
    } catch {
      // Storage blocked: still apply in memory for this session
      applyScheme(target)
    }

    onAnnounce(`Switched to ${target} theme`)
  }

  return (
    <header className="w-full shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 backdrop-blur-sm">
      <div className="mx-auto flex h-12 max-w-[1600px] items-center justify-between px-4 sm:px-6">
        <button
          type="button"
          onClick={onReset}
          className="group flex items-center gap-2.5 rounded-lg py-1 pr-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          aria-label="Clearcut home"
        >
          <span
            aria-hidden="true"
            className="grid h-8 w-8 shrink-0 grid-cols-2 grid-rows-2 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--text-primary)] p-1 transition-transform duration-200 group-hover:scale-105"
          >
            <span className="rounded-[2px] bg-[var(--bg-canvas)]/35" />
            <span className="rounded-[2px] bg-[var(--bg-canvas)]" />
            <span className="rounded-[2px] bg-[var(--bg-canvas)]" />
            <span className="rounded-[2px] bg-[var(--bg-canvas)]/35" />
          </span>
          <span className="text-[1.0625rem] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Clearcut
          </span>
        </button>

        <div className="flex items-center gap-2.5 sm:gap-3">
          <span className="hidden items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] sm:inline-flex">
            <Lock className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            100% private · stays on your device
          </span>

          <button
            type="button"
            id="theme-toggle-btn"
            onClick={handleToggleTheme}
            className="theme-toggle inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            title="Toggle light or dark theme"
          >
            <Sun className="icon-sun h-4 w-4" aria-hidden="true" />
            <span className="icon-sun sr-only">Switch to light theme</span>
            <Moon className="icon-moon h-4 w-4" aria-hidden="true" />
            <span className="icon-moon sr-only">Switch to dark theme</span>
          </button>

          {showReset && (
            <button
              type="button"
              id="header-new-image-btn"
              onClick={onReset}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] shadow-xs transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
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
