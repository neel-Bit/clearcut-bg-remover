# Clearcut — Private AI Background Remover

A client-side AI background remover built with **React**, **TypeScript**, **Vite**, **Tailwind CSS**, and **`@imgly/background-removal`** running in a dedicated Web Worker with **WebGPU acceleration** (automatic multi-threaded WebAssembly fallback).

> **New to web apps?** Read **[GUIDE.md](./GUIDE.md)** for a complete, jargon-free, click-by-click walkthrough on how to run this locally and deploy it online for free on Netlify or Vercel.

## Quick Commands

```bash
npm install      # Install dependencies (first time only)
npm run dev      # Start local dev server at http://localhost:5173
npm run build    # Build production bundle into dist/
npm run preview  # Preview the production build locally
```

## Features

- **100% client-side AI** — powered by `@imgly/background-removal` (`isnet_fp16`) inside a dedicated ES module Web Worker (`src/workers/bgRemoval.worker.ts`)
- **Faster without quality loss** — automatic **WebGPU** acceleration with graceful WASM fallback, idle background model preloading, and native `1024px` mask inference composited onto the full-resolution original image via hardware-accelerated canvas
- **Restore / Erase touch-up tools** — switch between freehand **Brush** (with **Radius** slider, `[` / `]`) and closed-shape **Lasso**; toggle smart **Edges On/Off** (with **Tol** sensitivity) to auto-detect matching regions and keep contrasting edges safe, or paint manually; plus faint original **Guide** overlay, Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), and Reset
- **Light & Dark mode** — persistent header theme toggle following system preference with zero FOUC
- **Interactive before/after editor** — unclipped draggable split-screen slider over an adaptive light/dark CSS transparency checkerboard
- **Backdrop previews & full-res PNG export** — Transparent, White, Black, and custom hex color picker; exports exact original resolution
- **Multi-threaded WebAssembly headers** — `COOP` / `COEP` configured in `vite.config.ts`, `vercel.json`, `netlify.toml`, and `public/_headers`
