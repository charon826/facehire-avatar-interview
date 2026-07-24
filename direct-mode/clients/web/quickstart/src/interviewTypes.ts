export type InterviewType = 'hr' | 'business' | 'pressure'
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
  status: 'in_progress' | 'completed'
  createdAt: string
  updatedAt: string
}

export type InterviewSummary = Omit<InterviewRecord, 'resumeText'>

export const interviewTypeOptions: Array<{
  value: InterviewType
  label: string
  description: string
  accent: string
}> = [
  {
    value: 'hr',
    label: 'HR 面',
    description: '求职动机、沟通表达、稳定性与职业规划',
    accent: '温和沟通',
  },
  {
    value: 'business',
    label: '业务面',
    description: '专业能力、项目经历、问题分析与岗位匹配',
    accent: '深度追问',
  },
  {
    value: 'pressure',
    label: '压力面',
    description: '高强度追问、逻辑应变与情绪稳定性',
    accent: '压力测试',
  },
]

export function interviewTypeLabel(type: InterviewType): string {
  return interviewTypeOptions.find((item) => item.value === type)?.label || type
}
