import {
  computeCircleRemoveMask,
  type CircleRemoveInput,
  type CircleRemoveResult,
} from '../utils/circleRemoveSegment'

export interface SmartSelectRequest {
  type: 'circle-remove'
  id: number
  input: CircleRemoveInput
}

export interface SmartSelectSuccessResponse {
  type: 'result'
  id: number
  result: CircleRemoveResult | null
  durationMs: number
}

export interface SmartSelectErrorResponse {
  type: 'error'
  id: number
  message: string
}

export type SmartSelectResponse = SmartSelectSuccessResponse | SmartSelectErrorResponse

interface WorkerGlobalLike {
  postMessage(message: SmartSelectResponse, transfer?: Transferable[]): void
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<SmartSelectRequest>) => void,
  ): void
}

const ctx = self as unknown as WorkerGlobalLike

ctx.addEventListener('message', (event: MessageEvent<SmartSelectRequest>) => {
  const data = event.data
  if (!data || data.type !== 'circle-remove') return

  const start = performance.now()
  try {
    const result = computeCircleRemoveMask(data.input)
    const durationMs = Math.round(performance.now() - start)
    const transfer: Transferable[] = result ? [result.removeMask.buffer] : []
    ctx.postMessage(
      {
        type: 'result',
        id: data.id,
        result,
        durationMs,
      },
      transfer,
    )
  } catch (err) {
    ctx.postMessage({
      type: 'error',
      id: data.id,
      message: err instanceof Error ? err.message : 'Smart selection failed.',
    })
  }
})
