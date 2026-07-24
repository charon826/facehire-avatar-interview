import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  InterviewInput,
  InterviewRecord,
  InterviewReport,
  InterviewSummary,
} from './interviewTypes.js'

type StoreShape = {
  interviews: InterviewRecord[]
}

const dataDir = path.resolve(
  process.env.FACEHIRE_DATA_DIR || path.join(process.cwd(), 'data'),
)
const dataFile = path.join(dataDir, 'interviews.json')
const tempFile = path.join(dataDir, 'interviews.tmp.json')

let mutationQueue: Promise<void> = Promise.resolve()

async function readStore(): Promise<StoreShape> {
  try {
    const raw = await readFile(dataFile, 'utf8')
    const parsed = JSON.parse(raw) as StoreShape
    return Array.isArray(parsed.interviews) ? parsed : { interviews: [] }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { interviews: [] }
    }
    throw error
  }
}

async function writeStore(store: StoreShape): Promise<void> {
  await mkdir(dataDir, { recursive: true })
  await writeFile(tempFile, JSON.stringify(store, null, 2), 'utf8')
  await rename(tempFile, dataFile)
}

function mutate<T>(operation: (store: StoreShape) => Promise<T> | T): Promise<T> {
  const result = mutationQueue.then(async () => {
    const store = await readStore()
    const value = await operation(store)
    await writeStore(store)
    return value
  })

  mutationQueue = result.then(() => undefined, () => undefined)
  return result
}

function withoutResumeText(record: InterviewRecord): InterviewSummary {
  const { resumeText: _resumeText, ...summary } = record
  return summary
}

export async function listInterviews(clientId: string): Promise<InterviewSummary[]> {
  const store = await readStore()
  return store.interviews
    .filter((record) => record.clientId === clientId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(withoutResumeText)
}

export async function getInterview(
  id: string,
  clientId: string,
): Promise<InterviewRecord | null> {
  const store = await readStore()
  return store.interviews.find(
    (record) => record.id === id && record.clientId === clientId,
  ) ?? null
}

export async function saveInterview(
  input: InterviewInput,
  id?: string,
): Promise<InterviewRecord> {
  return mutate((store) => {
    const now = new Date().toISOString()
    const existingIndex = id
      ? store.interviews.findIndex(
          (record) => record.id === id && record.clientId === input.clientId,
        )
      : -1

    if (existingIndex >= 0) {
      const existing = store.interviews[existingIndex]
      const updated: InterviewRecord = {
        ...existing,
        ...input,
        id: existing.id,
        clientId: existing.clientId,
        report: existing.report,
        updatedAt: now,
      }
      store.interviews[existingIndex] = updated
      return updated
    }

    const created: InterviewRecord = {
      ...input,
      id: randomUUID(),
      report: null,
      createdAt: now,
      updatedAt: now,
    }
    store.interviews.push(created)
    return created
  })
}

export async function attachReport(
  id: string,
  clientId: string,
  report: InterviewReport,
): Promise<InterviewRecord | null> {
  return mutate((store) => {
    const index = store.interviews.findIndex(
      (record) => record.id === id && record.clientId === clientId,
    )
    if (index < 0) return null

    const updated: InterviewRecord = {
      ...store.interviews[index],
      report,
      status: 'completed',
      updatedAt: new Date().toISOString(),
    }
    store.interviews[index] = updated
    return updated
  })
}

export async function deleteInterview(id: string, clientId: string): Promise<boolean> {
  return mutate((store) => {
    const originalLength = store.interviews.length
    store.interviews = store.interviews.filter(
      (record) => !(record.id === id && record.clientId === clientId),
    )
    return store.interviews.length < originalLength
  })
}
