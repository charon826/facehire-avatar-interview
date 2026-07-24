import path from 'node:path'
import { createRequire } from 'node:module'
import mammoth from 'mammoth'

const require = createRequire(import.meta.url)
const pdf = require('pdf-parse') as (
  buffer: Buffer,
) => Promise<{ text: string }>

const MAX_EXTRACTED_CHARACTERS = 30_000

function normalizeResumeText(value: string): string {
  return value
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_CHARACTERS)
}

export async function parseResume(
  fileName: string,
  mimeType: string,
  buffer: Buffer,
): Promise<string> {
  const extension = path.extname(fileName).toLowerCase()

  if (extension === '.pdf' || mimeType === 'application/pdf') {
    const result = await pdf(buffer)
    return normalizeResumeText(result.text)
  }

  if (
    extension === '.docx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const result = await mammoth.extractRawText({ buffer })
    return normalizeResumeText(result.value)
  }

  if (
    extension === '.txt' ||
    mimeType.startsWith('text/')
  ) {
    return normalizeResumeText(buffer.toString('utf8'))
  }

  throw new Error('仅支持 PDF、DOCX 或 TXT 简历')
}
