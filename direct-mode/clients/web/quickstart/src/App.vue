<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  type AvatarController,
  AvatarManager,
  AvatarSDK,
  AvatarView,
  ConnectionState,
  DrivingServiceMode,
} from '@spatius/avatarkit'
import {
  AVATAR_INPUT_SAMPLE_RATE,
  REALTIME_OUTPUT_SAMPLE_RATE,
  MicrophonePcmRecorder,
  resamplePcm16Mono,
} from './audio'
import { GeminiLiveClient } from './geminiLive'
import { OpenAIRealtimeClient } from './openaiRealtime'
import { QwenRealtimeClient } from './qwenRealtime'
import type { RealtimeClient, RealtimeHandlers } from './realtimeClient'
import {
  createInterview,
  generateReport,
  getInterview,
  listInterviews,
  parseResume,
  removeInterview,
  updateInterview,
  type InterviewPayload,
} from './interviewApi'
import {
  interviewTypeLabel,
  interviewTypeOptions,
  type InterviewMessage,
  type InterviewRecord,
  type InterviewSummary,
  type InterviewType,
} from './interviewTypes'

type ViewMode = 'interview' | 'history'

const CONNECTION_TIMEOUT_MS = 15_000
const container = ref<HTMLDivElement | null>(null)
const viewMode = ref<ViewMode>('interview')
const status = ref('填写岗位信息并选择面试类型，即可开始模拟面试。')
const avatarStatus = ref('未连接')
const realtimeStatus = ref('未连接')
const connectingAvatar = ref(false)
const connectingRealtime = ref(false)
const recording = ref(false)
const responding = ref(false)
const assistantText = ref('')
const userText = ref('')
const jobTitle = ref('产品经理')
const jobDescription = ref('负责用户研究、需求分析、产品方案设计与跨团队协作，关注 AI 产品落地与用户体验。')
const interviewType = ref<InterviewType>('business')
const messages = ref<InterviewMessage[]>([])
const currentInterview = ref<InterviewRecord | null>(null)
const history = ref<InterviewSummary[]>([])
const selectedHistory = ref<InterviewRecord | null>(null)
const historyLoading = ref(false)
const reportLoading = ref(false)
const resumeUploading = ref(false)
const historyReportOpen = ref(false)
const resumeName = ref('')
const resumeText = ref('')
const reportVisible = ref(false)

let avatarView: AvatarView | null = null
let realtimeClient: RealtimeClient | null = null
let recorder: MicrophonePcmRecorder | null = null
let pendingAvatarAudio: ArrayBuffer | null = null
let saveTimer: number | null = null

const appId = import.meta.env.VITE_SPATIUS_APP_ID ?? ''
const avatarId = import.meta.env.VITE_SPATIUS_AVATAR_ID ?? ''
let sessionToken = import.meta.env.VITE_SPATIUS_SESSION_TOKEN ?? ''
const backendBaseUrl = (
  import.meta.env.VITE_BACKEND_URL || window.location.origin
).replace(/\/$/, '')
const realtimeProvider = (import.meta.env.VITE_REALTIME_PROVIDER || 'qwen').toLowerCase()
const openAIRealtimeToken = import.meta.env.VITE_OPENAI_REALTIME_TOKEN ?? ''
const openAIRealtimeModel = import.meta.env.VITE_OPENAI_REALTIME_MODEL || 'gpt-realtime'
const realtimeVoice = import.meta.env.VITE_OPENAI_REALTIME_VOICE || 'marin'
const geminiApiKey = import.meta.env.VITE_GEMINI_API_KEY ?? ''
const geminiModel = import.meta.env.VITE_GEMINI_MODEL || 'gemini-2.5-flash-native-audio-preview-12-2025'
const geminiApiVersion = (import.meta.env.VITE_GEMINI_API_VERSION || 'v1alpha') as 'v1alpha' | 'v1beta'
const defaultQwenProxyUrl =
  `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/qwen-realtime`
const qwenProxyUrl = import.meta.env.VITE_QWEN_PROXY_URL || defaultQwenProxyUrl
const qwenVoice = import.meta.env.VITE_QWEN_VOICE || 'longanqian'
const baseInstructions =
  import.meta.env.VITE_REALTIME_INSTRUCTIONS ||
  '你是一名专业、简洁的中文模拟面试官。每轮只问一个问题。'

const clientId = (() => {
  const storageKey = 'facehire-client-id'
  const existing = window.localStorage.getItem(storageKey)
  if (existing) return existing
  const created = window.crypto.randomUUID()
  window.localStorage.setItem(storageKey, created)
  return created
})()

const typeInstructions: Record<InterviewType, string[]> = {
  hr: [
    '你正在进行 HR 面试，语气专业、友好。',
    '重点考察求职动机、沟通表达、稳定性、职业规划和团队匹配。',
    '避免深入拷问纯技术细节，但要对模糊动机和经历进行追问。',
  ],
  business: [
    '你正在进行业务面试，语气专业、直接。',
    '重点考察岗位专业能力、项目经历、问题解决、协作方式和结果产出。',
    '针对候选人的项目追问个人贡献、关键决策、量化结果和复盘。',
  ],
  pressure: [
    '你正在进行合规的压力面试，语气坚定、有挑战性但始终尊重候选人。',
    '对含糊、矛盾或缺少证据的回答连续追问，测试逻辑、应变和情绪稳定性。',
    '不得侮辱、歧视、威胁候选人，不询问受保护的敏感个人信息。',
  ],
}

const interviewInstructions = computed(() => [
  baseInstructions,
  `目标岗位：${jobTitle.value.trim() || '未填写'}`,
  `岗位描述：${jobDescription.value.trim() || '未填写'}`,
  `候选人简历：${resumeText.value.slice(0, 12_000) || '未上传简历'}`,
  ...typeInstructions[interviewType.value],
  '先简短问候并确认岗位，然后开始提问。',
  '每次只问一个问题，根据上一轮回答继续追问。',
  '不要在面试过程中直接给分或透露最终评价。',
].join('\n'))

function isMissingEnv(value: string): boolean {
  const trimmed = value.trim()
  return !trimmed || trimmed.startsWith('your_')
}

const missingConfig = computed(() => {
  const missing: string[] = []
  if (isMissingEnv(appId)) missing.push('VITE_SPATIUS_APP_ID')
  if (isMissingEnv(avatarId)) missing.push('VITE_SPATIUS_AVATAR_ID')

  if (realtimeProvider === 'qwen') {
    if (isMissingEnv(qwenProxyUrl)) missing.push('VITE_QWEN_PROXY_URL')
  } else if (realtimeProvider === 'gemini') {
    if (isMissingEnv(geminiApiKey)) missing.push('VITE_GEMINI_API_KEY')
  } else if (realtimeProvider === 'openai') {
    if (isMissingEnv(openAIRealtimeToken)) missing.push('VITE_OPENAI_REALTIME_TOKEN')
  } else {
    missing.push('VITE_REALTIME_PROVIDER')
  }
  return missing
})

const readyToRecord = computed(
  () => avatarStatus.value === '已连接' &&
    realtimeStatus.value === '已连接' &&
    !recording.value,
)
const userAnswerCount = computed(
  () => messages.value.filter((message) => message.role === 'user').length,
)
const interviewIsActive = computed(
  () => currentInterview.value?.status === 'in_progress',
)
const activeReport = computed(
  () => currentInterview.value?.report || null,
)
const modelLabel = computed(() => {
  if (realtimeProvider === 'qwen') return 'Qwen Audio Realtime'
  if (realtimeProvider === 'gemini') return `Gemini · ${geminiModel}`
  return `OpenAI · ${openAIRealtimeModel}`
})

function createMessage(role: 'user' | 'assistant', text: string): InterviewMessage {
  return {
    id: window.crypto.randomUUID(),
    role,
    text: text.trim(),
    createdAt: new Date().toISOString(),
  }
}

function buildPayload(statusValue: 'in_progress' | 'completed'): InterviewPayload {
  return {
    clientId,
    jobTitle: jobTitle.value.trim(),
    jobDescription: jobDescription.value.trim(),
    interviewType: interviewType.value,
    resumeName: resumeName.value,
    resumeText: resumeText.value,
    messages: messages.value,
    status: statusValue,
  }
}

function scheduleSave(): void {
  if (!currentInterview.value) return
  if (saveTimer) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    void persistInterview('in_progress')
  }, 500)
}

async function persistInterview(
  statusValue: 'in_progress' | 'completed',
): Promise<InterviewRecord | null> {
  if (!currentInterview.value) return null
  try {
    const updated = await updateInterview(
      backendBaseUrl,
      currentInterview.value.id,
      buildPayload(statusValue),
    )
    currentInterview.value = updated
    return updated
  } catch (error) {
    status.value = error instanceof Error ? error.message : '保存面试记录失败'
    return null
  }
}

async function loadHistory(): Promise<void> {
  historyLoading.value = true
  try {
    history.value = await listInterviews(backendBaseUrl, clientId)
  } catch (error) {
    status.value = error instanceof Error ? error.message : '历史记录加载失败'
  } finally {
    historyLoading.value = false
  }
}

async function openHistory(record: InterviewSummary): Promise<void> {
  try {
    selectedHistory.value = await getInterview(backendBaseUrl, record.id, clientId)
    historyReportOpen.value = false
  } catch (error) {
    status.value = error instanceof Error ? error.message : '记录详情加载失败'
  }
}

async function deleteHistory(record: InterviewSummary): Promise<void> {
  if (!window.confirm(`确定删除“${record.jobTitle}”的面试记录吗？`)) return
  try {
    await removeInterview(backendBaseUrl, record.id, clientId)
    if (selectedHistory.value?.id === record.id) {
      selectedHistory.value = null
      historyReportOpen.value = false
    }
    await loadHistory()
  } catch (error) {
    status.value = error instanceof Error ? error.message : '删除记录失败'
  }
}

async function handleResumeUpload(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return

  resumeUploading.value = true
  status.value = '正在安全解析简历，仅提取面试所需文本……'
  try {
    const parsed = await parseResume(backendBaseUrl, file)
    resumeName.value = parsed.fileName
    resumeText.value = parsed.text
    status.value = `简历解析完成，已提取 ${parsed.characterCount} 个字符。`
  } catch (error) {
    resumeName.value = ''
    resumeText.value = ''
    status.value = error instanceof Error ? error.message : '简历解析失败'
  } finally {
    resumeUploading.value = false
    input.value = ''
  }
}

function removeResume(): void {
  resumeName.value = ''
  resumeText.value = ''
  status.value = '已移除本次面试的简历内容。'
}

function formatAvatarError(error: unknown): string {
  console.error('[AvatarKit error]', error)
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object') {
    const value = error as { code?: unknown; message?: unknown }
    return [value.code, value.message]
      .filter((item): item is string => typeof item === 'string' && Boolean(item))
      .join(': ')
  }
  return String(error || '数字人连接失败')
}

function waitForAnimationChannel(controller: AvatarController): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    let lastError: string | null = null
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      window.clearTimeout(timeoutId)
      error ? reject(error) : resolve()
    }
    const timeoutId = window.setTimeout(
      () => finish(new Error(lastError ?? '等待数字人动画通道超时')),
      CONNECTION_TIMEOUT_MS,
    )
    controller.onConnectionState = (state) => {
      avatarStatus.value = state === ConnectionState.connected ? '已连接' : String(state)
      if (state === ConnectionState.connected) finish()
      if (state === ConnectionState.failed) {
        window.setTimeout(
          () => finish(new Error(lastError ?? '数字人动画通道连接失败')),
          100,
        )
      }
    }
    controller.onError = (error) => {
      lastError = formatAvatarError(error)
      finish(new Error(lastError))
    }
  })
}

async function requestSessionToken(): Promise<string> {
  const response = await fetch(`${backendBaseUrl}/session-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId }),
  })
  const data = await response.json() as { sessionToken?: string; error?: string; message?: string }
  if (!response.ok) {
    throw new Error(data.message || data.error || `Session Token 请求失败（${response.status}）`)
  }
  if (!data.sessionToken) throw new Error('后端没有返回 Session Token')
  return data.sessionToken
}

async function connectAvatar(): Promise<void> {
  if (connectingAvatar.value || avatarStatus.value === '已连接') return
  connectingAvatar.value = true
  try {
    status.value = '正在获取安全 Session Token……'
    sessionToken = await requestSessionToken()
    if (!AvatarSDK.configuration) {
      await AvatarSDK.initialize(appId, {
        region: 'us-west',
        drivingServiceMode: DrivingServiceMode.direct,
        audioFormat: {
          channelCount: 1,
          sampleRate: AVATAR_INPUT_SAMPLE_RATE,
        },
      })
    }
    AvatarSDK.setSessionToken(sessionToken)
    await nextTick()
    if (!container.value) throw new Error('数字人画布尚未准备好')
    if (!avatarView) {
      status.value = '正在加载 AI 面试官……'
      const avatar = await AvatarManager.shared.load(avatarId)
      avatarView = new AvatarView(avatar, container.value)
    }
    const controller = avatarView.controller
    await controller.initializeAudioContext()
    const channelReady = waitForAnimationChannel(controller)
    await Promise.all([controller.start(), channelReady])
    status.value = '数字人已连接，正在连接实时面试模型……'
  } catch (error) {
    avatarStatus.value = '连接失败'
    throw error
  } finally {
    connectingAvatar.value = false
  }
}

function finishAssistantMessage(): void {
  const text = assistantText.value.trim()
  const last = messages.value[messages.value.length - 1]
  if (text && !(last?.role === 'assistant' && last.text === text)) {
    messages.value.push(createMessage('assistant', text))
    scheduleSave()
  }
}

async function connectRealtime(): Promise<void> {
  if (connectingRealtime.value || realtimeClient?.connected) return
  connectingRealtime.value = true
  try {
    realtimeStatus.value = '连接中'
    const handlers: RealtimeHandlers = {
      onConnected: () => { realtimeStatus.value = '已连接' },
      onDisconnected: () => { realtimeStatus.value = '已断开' },
      onStatus: (message) => { status.value = message },
      onError: (message) => {
        status.value = message
        realtimeStatus.value = '异常'
        responding.value = false
        finishAvatarAudioTurn()
      },
      onAudioChunk: (chunk) => {
        responding.value = true
        sendAvatarAudioChunk(chunk)
      },
      onAudioDone: () => {
        finishAvatarAudioTurn()
        responding.value = false
      },
      onAssistantTextDelta: (delta) => { assistantText.value += delta },
      onAssistantTextDone: finishAssistantMessage,
      onUserTextDelta: (delta) => { userText.value += delta },
      onUserTextDone: (text) => {
        const normalized = text.trim()
        if (normalized) {
          messages.value.push(createMessage('user', normalized))
          scheduleSave()
        }
        userText.value = ''
      },
      onInputCommitted: () => {
        status.value = '回答已发送，面试官正在思考……'
      },
    }

    if (realtimeProvider === 'qwen') {
      realtimeClient = new QwenRealtimeClient({
        proxyUrl: qwenProxyUrl,
        voice: qwenVoice,
        instructions: interviewInstructions.value,
      }, handlers)
    } else if (realtimeProvider === 'gemini') {
      realtimeClient = new GeminiLiveClient({
        apiKey: geminiApiKey,
        model: geminiModel,
        instructions: interviewInstructions.value,
        apiVersion: geminiApiVersion,
      }, handlers)
    } else {
      realtimeClient = new OpenAIRealtimeClient({
        token: openAIRealtimeToken,
        model: openAIRealtimeModel,
        voice: realtimeVoice,
        instructions: interviewInstructions.value,
      }, handlers)
    }
    await realtimeClient.connect()
    status.value = '面试已准备好，请按住回答按钮开始作答。'
  } catch (error) {
    realtimeStatus.value = '连接失败'
    throw error
  } finally {
    connectingRealtime.value = false
  }
}

async function beginInterview(): Promise<void> {
  if (!jobTitle.value.trim()) {
    status.value = '请先填写目标岗位。'
    return
  }
  if (currentInterview.value?.status === 'completed') {
    status.value = '正在重建数字人会话……'
    await resetInterviewConnections()
  }
  reportVisible.value = false
  selectedHistory.value = null
  messages.value = []
  assistantText.value = ''
  userText.value = ''
  status.value = '正在创建本次面试记录……'

  try {
    currentInterview.value = await createInterview(
      backendBaseUrl,
      buildPayload('in_progress'),
    )
    await connectAvatar()
    await connectRealtime()
    await loadHistory()
  } catch (error) {
    status.value = error instanceof Error ? error.message : '面试启动失败'
    if (currentInterview.value && messages.value.length === 0) {
      void removeInterview(backendBaseUrl, currentInterview.value.id, clientId)
      currentInterview.value = null
    }
  }
}

function sendAvatarAudioChunk(chunk: ArrayBuffer): void {
  if (!avatarView) return
  const avatarAudio = resamplePcm16Mono(
    chunk,
    REALTIME_OUTPUT_SAMPLE_RATE,
    AVATAR_INPUT_SAMPLE_RATE,
  )
  if (pendingAvatarAudio) avatarView.controller.send(pendingAvatarAudio, false)
  pendingAvatarAudio = avatarAudio
}

function finishAvatarAudioTurn(): void {
  if (pendingAvatarAudio && avatarView) {
    avatarView.controller.send(pendingAvatarAudio, true)
  }
  pendingAvatarAudio = null
}

async function startRecording(): Promise<void> {
  if (!avatarView || !realtimeClient?.connected || recording.value) {
    status.value = '请先开始面试并等待服务连接完成。'
    return
  }
  try {
    if (responding.value) {
      realtimeClient.cancelResponse()
      avatarView.controller.interrupt()
      pendingAvatarAudio = null
      responding.value = false
    }
    assistantText.value = ''
    userText.value = ''
    recorder = new MicrophonePcmRecorder(realtimeClient.inputSampleRate)
    await recorder.start((pcm16) => realtimeClient?.appendInputAudio(pcm16))
    recording.value = true
    status.value = '正在录音，松开按钮提交回答。'
  } catch (error) {
    status.value = error instanceof Error ? error.message : '无法启动麦克风'
    recorder?.stop()
    recorder = null
  }
}

function stopRecording(): void {
  if (!recording.value) return
  recorder?.stop()
  recorder = null
  recording.value = false
  responding.value = true
  realtimeClient?.commitAndCreateResponse()
  status.value = '正在识别回答并生成下一轮问题……'
}

async function finishInterview(): Promise<void> {
  if (!currentInterview.value || reportLoading.value) return
  if (recording.value || responding.value) {
    status.value = '请等待当前一轮问答完成后再结束面试。'
    return
  }
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  finishAssistantMessage()
  realtimeClient?.close()
  realtimeClient = null
  realtimeStatus.value = '已断开'
  reportLoading.value = true
  status.value = '正在保存面试并生成证据化评分报告……'

  try {
    const saved = await persistInterview('completed')
    if (!saved) return
    currentInterview.value = await generateReport(
      backendBaseUrl,
      saved.id,
      clientId,
    )
    reportVisible.value = true
    selectedHistory.value = null
    status.value = currentInterview.value.report?.engine === 'qwen'
      ? 'Qwen 真实评分报告已生成。'
      : '评分服务暂不可用，已生成基础评估报告。'
    await loadHistory()
  } catch (error) {
    status.value = error instanceof Error ? error.message : '报告生成失败'
  } finally {
    reportLoading.value = false
  }
}

async function restartInterview(): Promise<void> {
  status.value = '正在重置数字人会话……'
  await resetInterviewConnections()
  currentInterview.value = null
  selectedHistory.value = null
  messages.value = []
  assistantText.value = ''
  userText.value = ''
  reportVisible.value = false
  status.value = '已准备好开始一轮新的模拟面试。'
}

function switchView(mode: ViewMode): void {
  viewMode.value = mode
  historyReportOpen.value = false
  if (mode === 'history') void loadHistory()
}

async function startNewInterviewFromHistory(): Promise<void> {
  viewMode.value = 'interview'
  historyReportOpen.value = false
  await nextTick()
  await restartInterview()
}

function printReport(): void {
  window.print()
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

async function dispose(): Promise<void> {
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  recorder?.stop()
  realtimeClient?.close()
  avatarView?.controller.close()
  avatarView?.dispose()
  recorder = null
  realtimeClient = null
  avatarView = null
  pendingAvatarAudio = null
  recording.value = false
  responding.value = false
  container.value?.replaceChildren()
}

async function resetInterviewConnections(): Promise<void> {
  await dispose()
  connectingAvatar.value = false
  connectingRealtime.value = false
  avatarStatus.value = '未连接'
  realtimeStatus.value = '未连接'
}

onMounted(() => {
  void loadHistory()
})
onBeforeUnmount(() => {
  void dispose()
})
</script>

<template>
  <main class="app-page">
    <header class="topbar">
      <button class="brand brand-button" @click="switchView('interview')">
        <span class="brand-mark">F</span>
        <span>
          <strong>FaceHire</strong>
          <small>AI 数字人面试陪练</small>
        </span>
      </button>
      <nav class="main-nav">
        <button :class="{ active: viewMode === 'interview' }" @click="switchView('interview')">
          模拟面试
        </button>
        <button :class="{ active: viewMode === 'history' }" @click="switchView('history')">
          历史记录
          <span v-if="history.length">{{ history.length }}</span>
        </button>
      </nav>
      <div class="top-status">
        <i />
        {{ modelLabel }}
      </div>
    </header>

    <div v-show="viewMode === 'interview'">
      <section class="hero">
        <div>
          <p class="eyebrow">REALTIME AI INTERVIEW</p>
          <h1>让每一次面试，都有明确的进步证据</h1>
          <p>上传简历、选择面试类型，与数字人实时对话，并获得基于实际回答的结构化评分报告。</p>
        </div>
        <div class="hero-metrics">
          <div><strong>3</strong><span>面试类型</span></div>
          <div><strong>{{ history.length }}</strong><span>历史练习</span></div>
        </div>
      </section>

      <section class="type-selector">
        <button
          v-for="option in interviewTypeOptions"
          :key="option.value"
          :class="{ active: interviewType === option.value }"
          :disabled="interviewIsActive"
          @click="interviewType = option.value"
        >
          <span class="type-check">{{ interviewType === option.value ? '✓' : '' }}</span>
          <span>
            <strong>{{ option.label }}</strong>
            <small>{{ option.description }}</small>
          </span>
          <em>{{ option.accent }}</em>
        </button>
      </section>

      <section class="workspace">
        <aside class="setup-card">
          <div class="section-heading">
            <span>01</span>
            <div><h2>面试设置</h2><p>岗位与候选人信息</p></div>
          </div>

          <label class="field">
            <span>目标岗位</span>
            <input v-model="jobTitle" :disabled="interviewIsActive" type="text" placeholder="例如：产品经理">
          </label>
          <label class="field">
            <span>岗位描述 / JD</span>
            <textarea
              v-model="jobDescription"
              :disabled="interviewIsActive"
              rows="5"
              placeholder="粘贴岗位职责与任职要求"
            />
          </label>

          <div class="resume-field">
            <div class="field-title">
              <span>候选人简历</span>
              <small>PDF / DOCX / TXT，最大 8 MB</small>
            </div>
            <div v-if="resumeName" class="resume-ready">
              <span class="file-icon">CV</span>
              <span><strong>{{ resumeName }}</strong><small>已提取 {{ resumeText.length }} 字符</small></span>
              <button :disabled="interviewIsActive" @click="removeResume">移除</button>
            </div>
            <label v-else class="upload-zone" :class="{ loading: resumeUploading }">
              <input
                type="file"
                accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                :disabled="resumeUploading || interviewIsActive"
                @change="handleResumeUpload"
              >
              <strong>{{ resumeUploading ? '正在解析…' : '上传简历' }}</strong>
              <span>用于生成针对性追问，不保存原文件</span>
            </label>
          </div>

          <button
            class="primary start-button"
            :disabled="connectingAvatar || connectingRealtime || missingConfig.length > 0 || interviewIsActive"
            @click="beginInterview"
          >
            {{
              connectingAvatar || connectingRealtime
                ? '正在连接…'
                : interviewIsActive
                  ? '面试进行中'
                  : currentInterview?.status === 'completed'
                    ? `开始新的${interviewTypeLabel(interviewType)}`
                    : `开始${interviewTypeLabel(interviewType)}`
            }}
          </button>
          <div v-if="missingConfig.length" class="config-warning">
            缺少配置：{{ missingConfig.join('、') }}
          </div>
          <div class="service-status">
            <div><span>数字人</span><strong :class="{ online: avatarStatus === '已连接' }">{{ avatarStatus }}</strong></div>
            <div><span>AI 面试官</span><strong :class="{ online: realtimeStatus === '已连接' }">{{ realtimeStatus }}</strong></div>
          </div>
        </aside>

        <section class="interview-card">
          <div class="interview-header">
            <div>
              <span class="interviewer-label">{{ interviewTypeLabel(interviewType) }}</span>
              <h2>FaceHire AI 面试官</h2>
            </div>
            <span class="model-chip">{{ modelLabel }}</span>
          </div>
          <div class="avatar-wrap">
            <div ref="container" class="avatar-stage" />
            <div class="avatar-overlay">
              <span class="connection-pill" :class="{ connected: avatarStatus === '已连接' }">
                <i />{{ avatarStatus === '已连接' ? '面试官在线' : '等待连接' }}
              </span>
            </div>
            <div v-if="!currentInterview" class="avatar-placeholder">
              <span>AI</span>
              <strong>数字人面试官已就绪</strong>
              <p>完成左侧设置后开始面试</p>
            </div>
          </div>
          <div class="caption-box">
            <span>{{ userText ? '你的回答' : responding ? '面试官正在回答' : '实时字幕' }}</span>
            <p>{{ userText || assistantText || '开始面试后，双方语音转写会显示在这里。' }}</p>
          </div>
          <div class="interview-controls">
            <button
              class="mic-button"
              :class="{ recording }"
              :disabled="!readyToRecord && !recording"
              @pointerdown="startRecording"
              @pointerup="stopRecording"
              @pointerleave="stopRecording"
              @pointercancel="stopRecording"
            >
              <span class="mic-icon">{{ recording ? '●' : '◉' }}</span>
              {{ recording ? '松开发送回答' : readyToRecord ? '按住回答' : '等待面试连接' }}
            </button>
            <button
              class="finish-button"
              :disabled="!currentInterview || reportLoading || recording || responding"
              @click="finishInterview"
            >
              {{ reportLoading ? '生成报告中…' : '结束并评分' }}
            </button>
          </div>
          <p class="interaction-tip">{{ status }}</p>
        </section>

        <aside class="transcript-card">
          <div class="section-heading compact">
            <span>02</span>
            <div><h2>面试记录</h2><p>双方转写与进度</p></div>
          </div>
          <div class="round-summary">
            <div><strong>{{ userAnswerCount }}</strong><span>已完成回答</span></div>
            <div><strong>{{ interviewTypeLabel(interviewType) }}</strong><span>当前模式</span></div>
          </div>
          <div class="transcript-list">
            <div v-if="messages.length === 0" class="empty-transcript">
              面试官的问题和你的回答会按时间显示在这里。
            </div>
            <article
              v-for="message in messages"
              :key="message.id"
              class="transcript-message"
              :class="{ candidate: message.role === 'user' }"
            >
              <div class="message-avatar">{{ message.role === 'user' ? '我' : 'AI' }}</div>
              <div>
                <span>{{ message.role === 'user' ? '候选人' : 'AI 面试官' }} · {{ formatDate(message.createdAt) }}</span>
                <p>{{ message.text }}</p>
              </div>
            </article>
          </div>
        </aside>
      </section>

      <section v-if="reportVisible && activeReport" class="report-shell print-area">
        <div class="report-heading">
          <div>
            <p class="eyebrow">INTERVIEW REPORT</p>
            <h2>{{ currentInterview?.jobTitle }} · {{ interviewTypeLabel(currentInterview?.interviewType || interviewType) }}</h2>
            <p>{{ activeReport.summary }}</p>
          </div>
          <div class="overall-score">
            <strong>{{ activeReport.overallScore }}</strong>
            <span>综合评分</span>
            <small>{{ activeReport.engine === 'qwen' ? 'Qwen 证据化评分' : '基础评估' }}</small>
          </div>
        </div>

        <div class="dimension-grid">
          <article v-for="dimension in activeReport.dimensions" :key="dimension.key">
            <div><strong>{{ dimension.label }}</strong><span>权重 {{ dimension.weight }}%</span><em>{{ dimension.score }}</em></div>
            <div class="score-track"><i :style="{ width: `${dimension.score}%` }" /></div>
            <p><b>证据：</b>{{ dimension.evidence }}</p>
            <p><b>建议：</b>{{ dimension.feedback }}</p>
          </article>
        </div>

        <div class="report-columns">
          <article class="positive">
            <h3>表现优势</h3>
            <ul><li v-for="item in activeReport.strengths" :key="item">{{ item }}</li></ul>
          </article>
          <article class="risk">
            <h3>待验证风险</h3>
            <ul><li v-for="item in activeReport.risks" :key="item">{{ item }}</li></ul>
          </article>
          <article class="action">
            <h3>下一步练习</h3>
            <ul><li v-for="item in activeReport.suggestions" :key="item">{{ item }}</li></ul>
          </article>
        </div>
        <div class="report-actions no-print">
          <button @click="printReport">打印 / 导出 PDF</button>
          <button class="primary" @click="restartInterview">开始新面试</button>
        </div>
        <p class="report-disclaimer">本报告用于模拟面试训练，不应作为真实招聘录用的唯一依据。</p>
      </section>
    </div>

    <section v-show="viewMode === 'history'" class="history-page">
      <div class="page-heading">
        <div><p class="eyebrow">PRACTICE HISTORY</p><h1>历史面试记录</h1><p>查看每次练习的对话、评分和进步轨迹。</p></div>
        <button class="primary" @click="startNewInterviewFromHistory">开始新面试</button>
      </div>
      <div class="history-layout">
        <div class="history-list">
          <div v-if="historyLoading" class="history-empty">正在加载历史记录……</div>
          <div v-else-if="history.length === 0" class="history-empty">
            <strong>还没有面试记录</strong><span>完成第一场模拟面试后，报告会保存在这里。</span>
          </div>
          <article
            v-for="record in history"
            v-else
            :key="record.id"
            :class="{ active: selectedHistory?.id === record.id }"
            @click="openHistory(record)"
          >
            <div class="history-score" :class="{ empty: !record.report }">
              {{ record.report?.overallScore ?? '—' }}
            </div>
            <div class="history-info">
              <span>{{ interviewTypeLabel(record.interviewType) }} · {{ formatDate(record.updatedAt) }}</span>
              <h3>{{ record.jobTitle }}</h3>
              <p>{{ record.messages.filter((message) => message.role === 'user').length }} 次回答 · {{ record.resumeName || '未上传简历' }}</p>
            </div>
            <span class="history-state" :class="{ done: record.status === 'completed' }">
              {{ record.status === 'completed' ? '已完成' : '进行中' }}
            </span>
            <button class="delete-button" title="删除记录" @click.stop="deleteHistory(record)">×</button>
          </article>
        </div>

        <div class="history-detail">
          <div v-if="!selectedHistory" class="history-empty detail-empty">
            <strong>选择一条记录查看详情</strong><span>完整对话与评分报告会显示在这里。</span>
          </div>
          <template v-else>
            <div class="detail-header">
              <div><span>{{ interviewTypeLabel(selectedHistory.interviewType) }}</span><h2>{{ selectedHistory.jobTitle }}</h2><p>{{ selectedHistory.jobDescription || '未填写岗位描述' }}</p></div>
              <strong v-if="selectedHistory.report">{{ selectedHistory.report.overallScore }}</strong>
            </div>
            <div class="detail-meta">
              <span>面试时间：{{ formatDate(selectedHistory.createdAt) }}</span>
              <span>简历：{{ selectedHistory.resumeName || '未上传' }}</span>
              <span>回答：{{ selectedHistory.messages.filter((message) => message.role === 'user').length }} 次</span>
            </div>
            <div class="detail-transcript">
              <article v-for="message in selectedHistory.messages" :key="message.id" :class="message.role">
                <strong>{{ message.role === 'user' ? '候选人' : 'AI 面试官' }}</strong>
                <p>{{ message.text }}</p>
              </article>
            </div>
            <button
              v-if="selectedHistory.report"
              class="view-report-button"
              @click="historyReportOpen = true"
            >
              查看完整评分报告
            </button>
          </template>
        </div>
      </div>

      <div
        v-if="historyReportOpen && selectedHistory?.report"
        class="history-report-modal"
        @click.self="historyReportOpen = false"
      >
        <div class="history-report-dialog">
          <button class="modal-close no-print" title="关闭报告" @click="historyReportOpen = false">×</button>
          <section class="report-shell history-report print-area">
            <div class="report-heading">
              <div>
                <p class="eyebrow">INTERVIEW REPORT</p>
                <h2>{{ selectedHistory.jobTitle }} · {{ interviewTypeLabel(selectedHistory.interviewType) }}</h2>
                <p>{{ selectedHistory.report.summary }}</p>
              </div>
              <div class="overall-score">
                <strong>{{ selectedHistory.report.overallScore }}</strong>
                <span>综合评分</span>
                <small>{{ selectedHistory.report.engine === 'qwen' ? 'Qwen 证据化评分' : '基础评估' }}</small>
              </div>
            </div>

            <div class="dimension-grid">
              <article v-for="dimension in selectedHistory.report.dimensions" :key="dimension.key">
                <div><strong>{{ dimension.label }}</strong><span>权重 {{ dimension.weight }}%</span><em>{{ dimension.score }}</em></div>
                <div class="score-track"><i :style="{ width: `${dimension.score}%` }" /></div>
                <p><b>证据：</b>{{ dimension.evidence }}</p>
                <p><b>建议：</b>{{ dimension.feedback }}</p>
              </article>
            </div>

            <div class="report-columns">
              <article class="positive">
                <h3>表现优势</h3>
                <ul><li v-for="item in selectedHistory.report.strengths" :key="item">{{ item }}</li></ul>
              </article>
              <article class="risk">
                <h3>待验证风险</h3>
                <ul><li v-for="item in selectedHistory.report.risks" :key="item">{{ item }}</li></ul>
              </article>
              <article class="action">
                <h3>下一步练习</h3>
                <ul><li v-for="item in selectedHistory.report.suggestions" :key="item">{{ item }}</li></ul>
              </article>
            </div>
            <div class="report-actions no-print">
              <button @click="printReport">打印 / 导出 PDF</button>
            </div>
            <p class="report-disclaimer">本报告用于模拟面试训练，不应作为真实招聘录用的唯一依据。</p>
          </section>
        </div>
      </div>
    </section>

    <footer>Powered by Spatius AvatarKit · Qwen Audio Realtime</footer>
  </main>
</template>
