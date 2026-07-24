import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  GEMINI_INPUT_SAMPLE_RATE,
} from './audio'
import type {
  RealtimeClient,
  RealtimeHandlers,
} from './realtimeClient'

type QwenPayload = Record<string, any>

export interface QwenRealtimeOptions {
  proxyUrl: string
  voice: string
  instructions: string
}

export class QwenRealtimeClient implements RealtimeClient {
  private readonly options: QwenRealtimeOptions
  private readonly handlers: RealtimeHandlers
  private ws: WebSocket | null = null

  readonly inputSampleRate = GEMINI_INPUT_SAMPLE_RATE

  constructor(
    options: QwenRealtimeOptions,
    handlers: RealtimeHandlers,
  ) {
    this.options = options
    this.handlers = handlers
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  connect(): Promise<void> {
    if (this.connected) {
      return Promise.resolve()
    }

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.options.proxyUrl)
      this.ws = ws

      ws.onopen = () => {
        this.send({
          type: 'session.update',
          session: {
            modalities: ['audio', 'text'],
            voice: this.options.voice,
            instructions: this.options.instructions,
            input_audio_format: 'pcm',
            output_audio_format: 'pcm',
            input_audio_transcription: {
              model: 'fun-asr',
            },
            turn_detection: null,
          },
        })

        this.handlers.onStatus?.(
          'Qwen connected. Waiting for session...',
        )
        this.handlers.onConnected?.()
        resolve()
      }

      ws.onerror = () => {
        const message =
          'Qwen WebSocket connection failed'

        this.handlers.onError?.(message)
        reject(new Error(message))
      }

      ws.onclose = () => {
        this.ws = null
        this.handlers.onDisconnected?.()
      }

      ws.onmessage = (message) => {
        this.handleMessage(message.data)
      }
    })
  }

  appendInputAudio(pcm16: ArrayBuffer): void {
    if (!pcm16.byteLength) return

    this.send({
      type: 'input_audio_buffer.append',
      audio: arrayBufferToBase64(pcm16),
    })
  }

  commitAndCreateResponse(): void {
    this.send({
      type: 'input_audio_buffer.commit',
    })

    this.send({
      type: 'response.create',
      response: {
        modalities: ['audio', 'text'],
      },
    })
  }

  cancelResponse(): void {
    if (!this.connected) return

    this.send({
      type: 'response.cancel',
    })

    this.send({
      type: 'input_audio_buffer.clear',
    })
  }

  close(): void {
    this.ws?.close(1000, 'Page closed')
    this.ws = null
  }

  private send(payload: QwenPayload): void {
    if (!this.connected) return

    this.ws?.send(JSON.stringify(payload))
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== 'string') return

    let event: QwenPayload

    try {
      event = JSON.parse(data)
    } catch {
      return
    }

    switch (event.type) {
      case 'session.created':
        this.handlers.onStatus?.(
          'Qwen session created...',
        )
        break

      case 'session.updated':
        this.handlers.onStatus?.(
          'Qwen realtime session ready'
        )
        break

      case 'input_audio_buffer.committed':
        this.handlers.onInputCommitted?.()
        break

      case 'conversation.item.input_audio_transcription.delta':
        if (typeof event.text === 'string') {
          this.handlers.onUserTextDelta?.(event.text)
        }
        break

      case 'conversation.item.input_audio_transcription.completed':
        if (typeof event.transcript === 'string') {
          this.handlers.onUserTextDone?.(event.transcript)
        }
        break

      case 'response.created':
        this.handlers.onStatus?.(
          'Qwen is responding...'
        )
        break

      case 'response.audio.delta':
        if (typeof event.delta === 'string') {
          this.handlers.onAudioChunk?.(
            base64ToArrayBuffer(event.delta),
          )
        }
        break

      case 'response.audio.done':
        this.handlers.onAudioDone?.()
        break

      case 'response.audio_transcript.delta':
      case 'response.text.delta':
        if (typeof event.delta === 'string') {
          this.handlers.onAssistantTextDelta?.(
            event.delta,
          )
        }
        break

      case 'response.audio_transcript.done':
      case 'response.text.done':
        this.handlers.onAssistantTextDone?.()
        break

      case 'response.done':
        this.handlers.onAudioDone?.()
        this.handlers.onStatus?.(
          'Qwen response complete'
        )
        break

      case 'error': {
        const message =
          event.error?.message ??
          event.message ??
          'Qwen realtime error'

        this.handlers.onError?.(String(message))
        break
      }

      default:
        break
    }
  }
}
