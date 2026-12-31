export type ProcessingStage = 'downloading' | 'processing'

export interface WorkerProcessRequest {
  type: 'process'
  id: number
  imageBlob: Blob
}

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
}

export interface WorkerResultMessage {
  type: 'result'
  id: number
  blob: Blob
  durationMs: number
  crossOriginIsolated: boolean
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
