export type ProcessingStage = 'downloading' | 'processing'

export type InferenceEngine = 'webgpu' | 'wasm'

export interface WorkerPreloadRequest {
  type: 'preload'
}

export interface WorkerProcessRequest {
  type: 'process'
  id: number
  /** Downscaled image blob (max 1024px side) matching ISNet's native tensor input */
  imageBlob: Blob
}

export type WorkerRequest = WorkerPreloadRequest | WorkerProcessRequest

export interface WorkerProgressMessage {
  type: 'progress'
  id: number
  stage: ProcessingStage
  /** 0-100, or null when indeterminate */
  percent: number | null
  detail: string
  loadedBytes?: number
  totalBytes?: number
  crossOriginIsolated: boolean
  engine?: InferenceEngine
}

export interface WorkerResultMessage {
  type: 'result'
  id: number
  /** White-RGB RGBA PNG whose alpha channel is the AI segmentation mask */
  maskBlob: Blob
  durationMs: number
  crossOriginIsolated: boolean
  engine: InferenceEngine
}

export interface WorkerErrorMessage {
  type: 'error'
  id: number
  message: string
}

export type WorkerResponse =
  | WorkerProgressMessage
  | WorkerResultMessage
  | WorkerErrorMessage

export interface SampleImage {
  id: string
  name: string
  caption: string
  url: string
  filename: string
}

export type BackgroundPreset =
  | { kind: 'transparent' }
  | { kind: 'color'; hex: string }
