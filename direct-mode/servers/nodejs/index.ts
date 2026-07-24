import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createServer } from 'node:http'
import cors from 'cors'
import dotenv from 'dotenv'
import express, { type Request, type Response } from 'express'
import multer from 'multer'
import { randomUUID } from 'node:crypto'
import { registerQwenProxy } from './qwenProxy.js'
import {
  attachReport,
  deleteInterview,
  getInterview,
  listInterviews,
  saveInterview,
} from './interviewStore.js'
import type {
  InterviewInput,
  InterviewMessage,
  InterviewStatus,
  InterviewType,
} from './interviewTypes.js'
import { parseResume } from './resumeParser.js'
import { generateInterviewReport } from './scoring.js'

const dotenvResult = dotenv.config({ override: true })
const dotenvMissing = Boolean((dotenvResult.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT')
const envPlaceholderValues = new Set([
  'your_spatius_api_key',
  'your_spatius_app_id',
  'your_api_key',
  'your_app_id',
  'replace_me',
])

const docsLinks = {
  keys: 'https://app.spatius.ai/apps',
  auth: 'https://docs.spatius.ai/api-reference/auth',
} as const

type JsonRecord = Record<string, unknown>
type SessionTokenRequestBody = {
  appId?: string
}

const app = express()
app.use(cors())
app.use(express.json({ limit: '2mb' }))

const resumeUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 8 * 1024 * 1024,
    files: 1,
  },
})

function asRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' ? (value as JsonRecord) : null
}

function readToken(container: JsonRecord): string | null {
  const directKeys = ['sessionKey', 'sessionToken', 'token'] as const

  for (const key of directKeys) {
    const value = container[key]
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
  }

  return null
}

function extractToken(payload: unknown): string | null {
  const root = asRecord(payload)
  if (!root) {
    return null
  }

  const rootToken = readToken(root)
  if (rootToken) {
    return rootToken
  }

  const data = asRecord(root.data)
  if (!data) {
    return null
  }

  return readToken(data)
}

function parseBool(value: string | undefined, fallback = false): boolean {
  if (typeof value !== 'string') return fallback
  if (value.toLowerCase() === 'true') return true
  if (value.toLowerCase() === 'false') return false
  return fallback
}

function parseIntSafe(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isNaN(parsed) ? fallback : parsed
}

function isPlaceholder(value: string | undefined): boolean {
  if (!value) return false
  return envPlaceholderValues.has(value.trim().toLowerCase())
}

function buildEnvError(opts: {
  missingEnvFile: boolean
  missingKeys: string[]
  placeholderKeys: string[]
}) {
  const { missingEnvFile, missingKeys, placeholderKeys } = opts
  return {
    error: 'invalid_server_env',
    message: 'Invalid token server configuration: create .env and replace placeholder values.',
    missingEnvFile,
    missingKeys,
    placeholderKeys,
    docs: docsLinks,
  }
}

function readRequiredString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field}不能为空`)
  }
  return value.trim().slice(0, maxLength)
}

function readOptionalString(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function normalizeUploadedFileName(value: string): string {
  if (!/[\u0080-\u00ff]/.test(value)) return value

  const decoded = Buffer.from(value, 'latin1').toString('utf8')
  return decoded.includes('\uFFFD') ? value : decoded
}

function readInterviewType(value: unknown): InterviewType {
  if (value === 'hr' || value === 'business' || value === 'pressure') {
    return value
  }
  throw new Error('interviewType必须为hr、business或pressure')
}

function readInterviewStatus(value: unknown): InterviewStatus {
  return value === 'completed' ? 'completed' : 'in_progress'
}

function readMessages(value: unknown): InterviewMessage[] {
  if (!Array.isArray(value)) return []

  return value.slice(0, 100).flatMap((item) => {
    const record = asRecord(item)
    if (!record || (record.role !== 'user' && record.role !== 'assistant')) return []
    const text = readOptionalString(record.text, 5_000)
    if (!text) return []

    return [{
      id: readOptionalString(record.id, 100) || randomUUID(),
      role: record.role,
      text,
      createdAt: readOptionalString(record.createdAt, 50) || new Date().toISOString(),
    }]
  })
}

function readInterviewInput(value: unknown): InterviewInput {
  const record = asRecord(value)
  if (!record) throw new Error('请求体格式错误')

  return {
    clientId: readRequiredString(record.clientId, 'clientId', 100),
    jobTitle: readRequiredString(record.jobTitle, 'jobTitle', 120),
    jobDescription: readOptionalString(record.jobDescription, 12_000),
    interviewType: readInterviewType(record.interviewType),
    resumeName: readOptionalString(record.resumeName, 255),
    resumeText: readOptionalString(record.resumeText, 30_000),
    messages: readMessages(record.messages),
    status: readInterviewStatus(record.status),
  }
}

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' })
})

app.post(
  '/api/resumes/parse',
  resumeUpload.single('resume'),
  async (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: '请选择简历文件' })
      return
    }

    try {
      const fileName = normalizeUploadedFileName(req.file.originalname)
      const text = await parseResume(
        fileName,
        req.file.mimetype,
        req.file.buffer,
      )
      if (!text) {
        res.status(422).json({ error: '没有从简历中提取到可用文本' })
        return
      }

      res.json({
        fileName,
        text,
        characterCount: text.length,
      })
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : '简历解析失败',
      })
    }
  },
)

app.get('/api/interviews', async (req: Request, res: Response) => {
  const clientId = readOptionalString(req.query.clientId, 100)
  if (!clientId) {
    res.status(400).json({ error: '缺少clientId' })
    return
  }

  res.json({ interviews: await listInterviews(clientId) })
})

app.get('/api/interviews/:id', async (req: Request, res: Response) => {
  const clientId = readOptionalString(req.query.clientId, 100)
  const record = clientId
    ? await getInterview(req.params.id, clientId)
    : null

  if (!record) {
    res.status(404).json({ error: '面试记录不存在' })
    return
  }

  res.json({ interview: record })
})

app.post('/api/interviews', async (req: Request, res: Response) => {
  try {
    const record = await saveInterview(readInterviewInput(req.body))
    res.status(201).json({ interview: record })
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : '保存面试失败',
    })
  }
})

app.put('/api/interviews/:id', async (req: Request, res: Response) => {
  try {
    const record = await saveInterview(readInterviewInput(req.body), req.params.id)
    res.json({ interview: record })
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : '更新面试失败',
    })
  }
})

app.post('/api/interviews/:id/report', async (req: Request, res: Response) => {
  const clientId = readOptionalString(asRecord(req.body)?.clientId, 100)
  const record = clientId
    ? await getInterview(req.params.id, clientId)
    : null

  if (!record) {
    res.status(404).json({ error: '面试记录不存在' })
    return
  }

  const report = await generateInterviewReport(record)
  const updated = await attachReport(record.id, clientId, report)
  res.json({ interview: updated })
})

app.delete('/api/interviews/:id', async (req: Request, res: Response) => {
  const clientId = readOptionalString(req.query.clientId, 100)
  if (!clientId || !(await deleteInterview(req.params.id, clientId))) {
    res.status(404).json({ error: '面试记录不存在' })
    return
  }
  res.status(204).send()
})

app.post('/session-token', async (req: Request<unknown, unknown, SessionTokenRequestBody>, res: Response) => {
  const mockMode = parseBool(process.env.TOKEN_MOCK_MODE, false)
  if (mockMode) {
    const expiredAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    res.json({ sessionToken: 'mock-session-token', expiredAt, mock: true })
    return
  }

  const appIdFromBody = req.body?.appId?.trim() || ''
  const appIdFromEnv = process.env.SPATIUS_APP_ID?.trim() || ''
  const apiKey = process.env.SPATIUS_API_KEY?.trim() || ''

  const missingKeys: string[] = []
  const placeholderKeys: string[] = []
  if (!apiKey) {
    missingKeys.push('SPATIUS_API_KEY')
  } else if (isPlaceholder(apiKey)) {
    placeholderKeys.push('SPATIUS_API_KEY')
  }

  if (!appIdFromBody) {
    if (!appIdFromEnv) {
      missingKeys.push('SPATIUS_APP_ID')
    } else if (isPlaceholder(appIdFromEnv)) {
      placeholderKeys.push('SPATIUS_APP_ID')
    }
  }

  if (missingKeys.length > 0 || placeholderKeys.length > 0) {
    res.status(500).json(buildEnvError({
      missingEnvFile: dotenvMissing,
      missingKeys,
      placeholderKeys,
    }))
    return
  }

  const appId = appIdFromBody || appIdFromEnv
  if (!appId) {
    res.status(400).json({ error: 'missing_app_id' })
    return
  }

  const ttlMinutes = parseIntSafe(process.env.SESSION_TOKEN_TTL_MINUTES, 55)
  const region = (process.env.SPATIUS_REGION || 'us-west').trim() || 'us-west'
  const explicitEndpoint = (process.env.SPATIUS_CONSOLE_ENDPOINT || '').trim()
  const endpoint = (explicitEndpoint || `https://console.${region}.spatius.ai/v1/console`).replace(/\/$/, '')
  const expireAt = Math.floor((Date.now() + ttlMinutes * 60 * 1000) / 1000)

  const url = `${endpoint}/session-tokens`
  const requestBody = { appId, expire_at: expireAt }
  console.log(`[session-token] POST ${url}`)
  console.log(`[session-token] request body:`, JSON.stringify(requestBody))

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
      },
      body: JSON.stringify(requestBody),
    })

    const text = await response.text()
    console.log(`[session-token] response status: ${response.status}`)
    console.log(`[session-token] response body: ${text}`)
    const payload = text ? JSON.parse(text) : {}

    if (!response.ok) {
      console.error(`[session-token] upstream error: ${response.status} ${text}`)
      res.status(502).json({ error: 'session_token_request_failed', detail: text })
      return
    }

    const upstreamErrors = asRecord(payload)?.errors
    if (upstreamErrors) {
      console.error(`[session-token] upstream errors:`, JSON.stringify(upstreamErrors))
      res.status(502).json({ error: 'session_token_request_failed', detail: upstreamErrors })
      return
    }

    const token = extractToken(payload)
    if (!token) {
      console.error(`[session-token] token not found in payload:`, JSON.stringify(payload))
      res.status(502).json({ error: 'session_token_missing', payload })
      return
    }

    console.log(`[session-token] success, token length: ${token.length}`)
    res.json({ sessionToken: token, expiredAt: new Date(expireAt * 1000).toISOString() })
  } catch (error) {
    console.error(`[session-token] fetch error:`, error)
    res.status(502).json({ error: 'session_token_request_failed', detail: String(error) })
  }
})

const port = parseIntSafe(process.env.PORT ?? process.env.TOKEN_SERVER_PORT, 8090)

const currentFile = fileURLToPath(import.meta.url)
const currentDir = path.dirname(currentFile)
const frontendDistDir = path.resolve(
  currentDir,
  '../../../clients/web/quickstart/dist',
)

if (existsSync(frontendDistDir)) {
  app.use(express.static(frontendDistDir))

  app.use((req, res, next) => {
    if (req.method !== 'GET') {
      next()
      return
    }

    res.sendFile(path.join(frontendDistDir, 'index.html'))
  })

  console.log(`FaceHire frontend served from ${frontendDistDir}`)
} else {
  console.warn(`FaceHire frontend dist not found: ${frontendDistDir}`)
}

const server = createServer(app)

registerQwenProxy(server)

server.listen(port, () => {
  console.log(`sdk token node server listening on :${port}`)
})

