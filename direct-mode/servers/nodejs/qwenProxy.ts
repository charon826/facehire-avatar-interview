import type { Server as HttpServer } from 'node:http'
import WebSocket, {
  WebSocketServer,
  type RawData,
} from 'ws'

const QWEN_MODEL = 'qwen-audio-3.0-realtime-flash'

type PendingMessage = {
  data: RawData
  isBinary: boolean
}

function sendProxyError(client: WebSocket, message: string): void {
  if (client.readyState !== WebSocket.OPEN) return

  client.send(
    JSON.stringify({
      type: 'error',
      error: {
        message,
      },
    }),
  )
}

function safeClose(
  socket: WebSocket,
  code = 1011,
  reason = 'Connection closed',
): void {
  if (
    socket.readyState !== WebSocket.OPEN &&
    socket.readyState !== WebSocket.CONNECTING
  ) {
    return
  }

  try {
    socket.close(code, reason.slice(0, 100))
  } catch {
    socket.terminate()
  }
}

export function registerQwenProxy(server: HttpServer): void {
  const qwenApiKey = process.env.DASHSCOPE_API_KEY?.trim() || ''
  const qwenRealtimeHost =
      process.env.DASHSCOPE_REALTIME_HOST?.trim() || ''

  const qwenServer = new WebSocketServer({
    server,
    path: '/qwen-realtime',
  })

  qwenServer.on('connection', (client) => {
    if (!qwenApiKey || !qwenRealtimeHost) {
      sendProxyError(
        client,
        'Qwen backend configuration is missing. Check DASHSCOPE_API_KEY and DASHSCOPE_REALTIME_HOST.',
      )
      safeClose(client, 1011, 'Qwen configuration missing')
      return
    }

    const qwenUrl =
      `wss://${qwenRealtimeHost}` +
      `/api-ws/v1/realtime?model=${encodeURIComponent(QWEN_MODEL)}`

    const upstream = new WebSocket(qwenUrl, {
      headers: {
  	  Authorization: `Bearer ${qwenApiKey}`,
 	   'OpenAI-Beta': 'realtime=v1',
 	   'User-Agent': 'facehire-demo/0.1',
      },
    })

    const pendingMessages: PendingMessage[] = []

    client.on('message', (data, isBinary) => {
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(data, { binary: isBinary })
        return
      }

      if (upstream.readyState === WebSocket.CONNECTING) {
        pendingMessages.push({ data, isBinary })
      }
    })

    upstream.on('open', () => {
      console.log('[qwen] upstream WebSocket connected')

      for (const message of pendingMessages) {
        upstream.send(message.data, {
          binary: message.isBinary,
        })
      }

      pendingMessages.length = 0
    })

    upstream.on('message', (data, isBinary) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data, { binary: isBinary })
      }
    })

    upstream.on('unexpected-response', (_request, response) => {
      const message =
        `Qwen WebSocket handshake failed: HTTP ${response.statusCode}`

      console.error(`[qwen] ${message}`)
      sendProxyError(client, message)
      safeClose(client, 1011, 'Qwen handshake failed')
    })

    upstream.on('error', (error) => {
      console.error('[qwen] upstream error:', error.message)
      sendProxyError(
        client,
        `Qwen connection error: ${error.message}`,
      )
    })

    upstream.on('close', (code, reason) => {
      console.log(
        `[qwen] upstream closed: ${code} ${reason.toString()}`,
      )

      if (
        client.readyState === WebSocket.OPEN ||
        client.readyState === WebSocket.CONNECTING
      ) {
        safeClose(client, 1011, 'Qwen upstream closed')
      }
    })

    client.on('close', () => {
      safeClose(upstream, 1000, 'Browser disconnected')
    })

    client.on('error', (error) => {
      console.error('[qwen] browser socket error:', error.message)
      safeClose(upstream, 1011, 'Browser socket error')
    })
  })

  console.log(
    'Qwen WebSocket proxy registered at /qwen-realtime',
  )
}