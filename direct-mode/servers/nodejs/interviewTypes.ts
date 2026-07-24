export type InterviewType = 'hr' | 'business' | 'pressure'
export type InterviewStatus = 'in_progress' | 'completed'
export type MessageRole = 'user' | 'assistant'

export type InterviewMessage = {
  id: string
  role: MessageRole
  text: string
  createdAt: string
}

export type ScoreDimension = {
  key: string
  label: string
  score: number
  weight: number
  evidence: string
  feedback: string
}

export type InterviewReport = {
  overallScore: number
  summary: string
  dimensions: ScoreDimension[]
  strengths: string[]
  risks: string[]
  suggestions: string[]
  generatedAt: string
  engine: 'qwen' | 'fallback'
}

export type InterviewRecord = {
  id: string
  clientId: string
  jobTitle: string
  jobDescription: string
  interviewType: InterviewType
  resumeName: string
  resumeText: string
  messages: InterviewMessage[]
  report: InterviewReport | null
  status: InterviewStatus
  createdAt: string
  updatedAt: string
}

export type InterviewInput = Pick<
  InterviewRecord,
  | 'clientId'
  | 'jobTitle'
  | 'jobDescription'
  | 'interviewType'
  | 'resumeName'
  | 'resumeText'
  | 'messages'
  | 'status'
>

export type InterviewSummary = Omit<InterviewRecord, 'resumeText'>
