import type {
  InterviewRecord,
  InterviewReport,
  InterviewType,
  ScoreDimension,
} from './interviewTypes.js'

const scoreDimensions: Record<
  InterviewType,
  Array<Pick<ScoreDimension, 'key' | 'label' | 'weight'>>
> = {
  hr: [
    { key: 'motivation', label: '求职动机', weight: 25 },
    { key: 'communication', label: '沟通表达', weight: 25 },
    { key: 'stability', label: '稳定性与规划', weight: 20 },
    { key: 'culture', label: '文化与团队匹配', weight: 15 },
    { key: 'jobMatch', label: '岗位匹配度', weight: 15 },
  ],
  business: [
    { key: 'professional', label: '专业能力', weight: 30 },
    { key: 'project', label: '项目经验', weight: 25 },
    { key: 'problemSolving', label: '问题解决', weight: 20 },
    { key: 'communication', label: '沟通协作', weight: 15 },
    { key: 'jobMatch', label: '岗位匹配度', weight: 10 },
  ],
  pressure: [
    { key: 'composure', label: '抗压与稳定', weight: 25 },
    { key: 'logic', label: '逻辑与应变', weight: 25 },
    { key: 'evidence', label: '事实与数据', weight: 20 },
    { key: 'communication', label: '表达边界感', weight: 15 },
    { key: 'jobMatch', label: '岗位匹配度', weight: 15 },
  ],
}

function clampScore(value: unknown): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return 60
  return Math.max(0, Math.min(100, Math.round(parsed)))
}

function cleanStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback
  const items = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 6)
  return items.length ? items : fallback
}

function fallbackReport(record: InterviewRecord): InterviewReport {
  const userMessages = record.messages.filter((message) => message.role === 'user')
  const answerLength = userMessages.reduce((sum, message) => sum + message.text.length, 0)
  const base = Math.min(78, 45 + userMessages.length * 5 + Math.floor(answerLength / 180))
  const dimensions = scoreDimensions[record.interviewType].map((dimension, index) => ({
    ...dimension,
    score: clampScore(base + (index % 2 === 0 ? 2 : -2)),
    evidence: userMessages[index]?.text.slice(0, 100) || '本次记录中的有效回答证据较少。',
    feedback: userMessages.length
      ? '已根据回答完整度与具体程度进行基础评估。'
      : '建议完成更多问答后重新生成报告。',
  }))
  const overallScore = Math.round(
    dimensions.reduce((sum, item) => sum + item.score * item.weight, 0) / 100,
  )

  return {
    overallScore,
    summary: '当前未能调用 AI 评分服务，已生成可解释的基础评分。补充带有数据、行动和结果的回答后可获得更准确的评估。',
    dimensions,
    strengths: ['已完成模拟面试流程', '能够围绕目标岗位进行回答'],
    risks: ['有效回答证据仍然有限', '部分结论缺少可量化结果'],
    suggestions: [
      '使用 STAR 结构说明情境、任务、行动和结果。',
      '每个项目回答至少补充一个量化指标和个人贡献。',
      '重新练习后对比历史报告中的维度变化。',
    ],
    generatedAt: new Date().toISOString(),
    engine: 'fallback',
  }
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]
  const candidate = fenced || text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  return JSON.parse(candidate)
}

export async function generateInterviewReport(
  record: InterviewRecord,
): Promise<InterviewReport> {
  const apiKey = process.env.DASHSCOPE_API_KEY?.trim()
  const endpoint = (
    process.env.DASHSCOPE_CHAT_ENDPOINT ||
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
  ).trim()
  const model = (process.env.DASHSCOPE_SCORING_MODEL || 'qwen-plus').trim()

  if (!apiKey) return fallbackReport(record)

  const rubric = scoreDimensions[record.interviewType]
  const transcript = record.messages
    .map((message) => `${message.role === 'user' ? '候选人' : '面试官'}：${message.text}`)
    .join('\n')
    .slice(0, 45_000)

  const prompt = [
    '你是一名审慎、证据导向的模拟面试评估专家。',
    '只依据候选人实际回答评分，不得把面试官的话当成候选人证据。',
    '证据不足时必须降低分数并明确说明，不得推断年龄、性别、民族、健康、婚育等敏感属性。',
    `岗位：${record.jobTitle}`,
    `岗位描述：${record.jobDescription}`,
    `面试类型：${record.interviewType}`,
    `简历文本：${record.resumeText || '未上传简历'}`,
    `评分维度：${JSON.stringify(rubric)}`,
    `对话记录：\n${transcript || '无有效对话'}`,
    '输出纯 JSON，字段必须为：overallScore(number), summary(string), dimensions(array), strengths(string[]), risks(string[]), suggestions(string[])。',
    'dimensions 每项必须包含 key,label,score,weight,evidence,feedback，并严格使用给定维度与权重。',
  ].join('\n\n')

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content: '你只输出有效 JSON，不输出 Markdown 或解释。',
          },
          { role: 'user', content: prompt },
        ],
        temperature: 0.2,
        response_format: { type: 'json_object' },
      }),
    })

    if (!response.ok) {
      console.error(`[score] DashScope request failed: ${response.status}`)
      return fallbackReport(record)
    }

    const payload = await response.json() as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const content = payload.choices?.[0]?.message?.content
    if (!content) return fallbackReport(record)

    const parsed = extractJson(content) as Record<string, unknown>
    const rawDimensions = Array.isArray(parsed.dimensions) ? parsed.dimensions : []
    const dimensions = rubric.map((expected) => {
      const candidate = rawDimensions.find(
        (item) => item && typeof item === 'object' &&
          (item as Record<string, unknown>).key === expected.key,
      ) as Record<string, unknown> | undefined
      return {
        ...expected,
        score: clampScore(candidate?.score),
        evidence: String(candidate?.evidence || '未提供充分回答证据。').slice(0, 240),
        feedback: String(candidate?.feedback || '建议补充更具体的事实与结果。').slice(0, 240),
      }
    })
    const weightedScore = Math.round(
      dimensions.reduce((sum, item) => sum + item.score * item.weight, 0) / 100,
    )

    return {
      overallScore: weightedScore,
      summary: String(parsed.summary || '已根据本次面试记录生成评估。').slice(0, 800),
      dimensions,
      strengths: cleanStringArray(parsed.strengths, ['完成了本次模拟面试']),
      risks: cleanStringArray(parsed.risks, ['部分维度缺少充分证据']),
      suggestions: cleanStringArray(parsed.suggestions, ['使用 STAR 结构补充具体事实与结果']),
      generatedAt: new Date().toISOString(),
      engine: 'qwen',
    }
  } catch (error) {
    console.error('[score] Failed to generate report:', error)
    return fallbackReport(record)
  }
}
