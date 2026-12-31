# Clearcut — Private AI Background Remover

A client-side AI background remover built with **React**, **TypeScript**, **Vite**, **Tailwind CSS**, and **`@imgly/background-removal`** running in a dedicated Web Worker with multi-threaded WebAssembly (`COOP`/`COEP` headers).

> **New to web apps?** Read **[GUIDE.md](./GUIDE.md)** for a complete, jargon-free, click-by-click walkthrough on how to run this locally and deploy it online for free on Netlify or Vercel.

## Quick Commands

```bash
npm install      # Install dependencies (first time only)
npm run dev      # Start local dev server at http://localhost:5173
npm run build    # Build production bundle into dist/
npm run preview  # Preview the production build locally
```

## Features

- **100% client-side AI** — powered by `@imgly/background-removal` inside a dedicated ES module Web Worker (`src/workers/bgRemoval.worker.ts`)
- **Multi-threaded WebAssembly** — `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` configured in `vite.config.ts`, `vercel.json`, `netlify.toml`, and `public/_headers` (copied into `dist/_headers`)
- **Multiple input methods** — drag-and-drop, PNG/JPG/WebP file picker, `Ctrl+V` / `Cmd+V` clipboard paste, and 2 built-in sample images
- **Two-stage progress UX** — distinct first-time AI model download progress vs. background removal stage with cancel and error recovery
- **Interactive before/after editor** — accessible draggable split-screen slider over a CSS transparency checkerboard
- **Backdrop previews** — Transparent, White, Black, and custom hex color picker
- **Full-resolution PNG export** — preserves original dimensions (lossless transparent PNG or composited solid backdrop)
