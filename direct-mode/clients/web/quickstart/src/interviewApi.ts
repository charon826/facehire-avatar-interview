import type {
  InterviewMessage,
  InterviewRecord,
  InterviewSummary,
  InterviewType,
} from './interviewTypes'

export type InterviewPayload = {
  clientId: string
  jobTitle: string
  jobDescription: string
  interviewType: InterviewType
  resumeName: string
  resumeText: string
  messages: InterviewMessage[]
  status: 'in_progress' | 'completed'
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const payload = response.status === 204
    ? null
    : await response.json().catch(() => null) as { error?: string } | null

  if (!response.ok) {
    throw new Error(payload?.error || `请求失败（${response.status}）`)
  }
  return payload as T
}

export async function parseResume(
  backendBaseUrl: string,
  file: File,
): Promise<{ fileName: string; text: string; characterCount: number }> {
  const form = new FormData()
  form.append('resume', file)
  return requestJson(`${backendBaseUrl}/api/resumes/parse`, {
    method: 'POST',
    body: form,
  })
}

export async function createInterview(
  backendBaseUrl: string,
  payload: InterviewPayload,
): Promise<InterviewRecord> {
  const result = await requestJson<{ interview: InterviewRecord }>(
    `${backendBaseUrl}/api/interviews`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )
  return result.interview
}

export async function updateInterview(
  backendBaseUrl: string,
  id: string,
  payload: InterviewPayload,
): Promise<InterviewRecord> {
  const result = await requestJson<{ interview: InterviewRecord }>(
    `${backendBaseUrl}/api/interviews/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )
  return result.interview
}

export async function generateReport(
  backendBaseUrl: string,
  id: string,
  clientId: string,
): Promise<InterviewRecord> {
  const result = await requestJson<{ interview: InterviewRecord }>(
    `${backendBaseUrl}/api/interviews/${encodeURIComponent(id)}/report`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId }),
    },
  )
  return result.interview
}

export async function listInterviews(
  backendBaseUrl: string,
  clientId: string,
): Promise<InterviewSummary[]> {
  const result = await requestJson<{ interviews: InterviewSummary[] }>(
    `${backendBaseUrl}/api/interviews?clientId=${encodeURIComponent(clientId)}`,
  )
  return result.interviews
}

export async function getInterview(
  backendBaseUrl: string,
  id: string,
  clientId: string,
): Promise<InterviewRecord> {
  const result = await requestJson<{ interview: InterviewRecord }>(
    `${backendBaseUrl}/api/interviews/${encodeURIComponent(id)}?clientId=${encodeURIComponent(clientId)}`,
  )
  return result.interview
}

export async function removeInterview(
  backendBaseUrl: string,
  id: string,
  clientId: string,
): Promise<void> {
  await requestJson(
    `${backendBaseUrl}/api/interviews/${encodeURIComponent(id)}?clientId=${encodeURIComponent(clientId)}`,
    { method: 'DELETE' },
  )
}
