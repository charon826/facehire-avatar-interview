<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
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

type AudioSource = 'sample' | 'realtime'

const CONNECTION_TIMEOUT_MS = 15_000
const QUICKSTART_AUDIO_URL = '/quickstart_voice.pcm'

const container = ref<HTMLDivElement | null>(null)
const audioSource = ref<AudioSource>('realtime')
const status = ref('Connect the avatar, then send the bundled sample audio.')
const avatarStatus = ref('Not connected')
const realtimeStatus = ref('Not connected')
const connectingAvatar = ref(false)
const connectingRealtime = ref(false)
const sendingSample = ref(false)
const recording = ref(false)
const responding = ref(false)
const assistantText = ref('')
const jobTitle = ref('产品经理')
const jobDescription = ref('负责用户研究、需求分析、产品方案设计与跨团队协作，关注 AI 产品落地与用户体验。')
const transcriptHistory = ref<string[]>([])
const reportVisible = ref(false)

let avatarView: AvatarView | null = null
let realtimeClient: RealtimeClient | null = null
let recorder: MicrophonePcmRecorder | null = null
let pendingAvatarAudio: ArrayBuffer | null = null

const appId = import.meta.env.VITE_SPATIUS_APP_ID ?? ''
const avatarId = import.meta.env.VITE_SPATIUS_AVATAR_ID ?? ''
let sessionToken = import.meta.env.VITE_SPATIUS_SESSION_TOKEN ?? ''

const backendBaseUrl = (
  import.meta.env.VITE_BACKEND_URL ||
  window.location.origin
).replace(/\/$/, '')
const realtimeProvider = (import.meta.env.VITE_REALTIME_PROVIDER || 'openai').toLowerCase()
const openAIRealtimeToken = import.meta.env.VITE_OPENAI_REALTIME_TOKEN ?? ''
const openAIRealtimeModel = import.meta.env.VITE_OPENAI_REALTIME_MODEL || 'gpt-realtime'
const realtimeVoice = import.meta.env.VITE_OPENAI_REALTIME_VOICE || 'marin'
const geminiApiKey = import.meta.env.VITE_GEMINI_API_KEY ?? ''
const geminiModel = import.meta.env.VITE_GEMINI_MODEL || 'gemini-2.5-flash-native-audio-preview-12-2025'
const geminiApiVersion = (import.meta.env.VITE_GEMINI_API_VERSION || 'v1alpha') as 'v1alpha' | 'v1beta'
const defaultQwenProxyUrl =
  `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/qwen-realtime`

const qwenProxyUrl =
  import.meta.env.VITE_QWEN_PROXY_URL ||
  defaultQwenProxyUrl

const qwenVoice =
  import.meta.env.VITE_QWEN_VOICE ||
  'longanqian'
const realtimeInstructions =
  import.meta.env.VITE_REALTIME_INSTRUCTIONS ||
  import.meta.env.VITE_OPENAI_REALTIME_INSTRUCTIONS ||
  import.meta.env.VITE_GEMINI_INSTRUCTIONS ||
  'You are a concise, friendly avatar assistant. Keep replies short enough for a realtime demo.'

const interviewInstructions = computed(() => {
  const role = jobTitle.value.trim() || '目标岗位'
  const jd = jobDescription.value.trim() || '用户暂未提供岗位描述'

  return [
    realtimeInstructions,
    `候选人目标岗位：${role}`,
    `岗位描述：${jd}`,
    '你正在进行一场结构化模拟面试。',
    '先简短问好，再询问候选人的背景与求职动机。',
    '每次只问一个问题，根据上一轮回答追问。',
    '重点考察岗位匹配、项目经历、问题解决、协作沟通和职业规划。',
    '回答保持专业、自然，每次一到两句话。',
  ].join('\n')
})

function isMissingEnv(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length === 0 || trimmed.startsWith('your_')
}

const isRealtimeMode = computed(() => audioSource.value === 'realtime')

const sourceLabel = computed(() => {
  return isRealtimeMode.value ? 'Realtime conversation' : 'Sample audio'
})

const realtimeModelLabel = computed(() => {
  if (realtimeProvider === 'qwen') {
    return 'qwen · qwen-audio-3.0-realtime-flash'
  }

  if (realtimeProvider === 'gemini') {
    return `gemini · ${geminiModel}`
  }

  if (realtimeProvider === 'openai') {
    return `openai · ${openAIRealtimeModel}`
  }

  return realtimeProvider
})

const missingSpatiusConfig = computed(() => {
  const missing: string[] = []

  if (isMissingEnv(appId)) {
    missing.push('VITE_SPATIUS_APP_ID')
  }

  if (isMissingEnv(avatarId)) {
    missing.push('VITE_SPATIUS_AVATAR_ID')
  }

  return missing
})

const missingRealtimeConfig = computed(() => {
  const missing: string[] = []

  if (realtimeProvider === 'qwen') {
    if (isMissingEnv(qwenProxyUrl)) {
      missing.push('VITE_QWEN_PROXY_URL')
    }
  } else if (realtimeProvider === 'gemini') {
    if (isMissingEnv(geminiApiKey)) {
      missing.push('VITE_GEMINI_API_KEY')
    }
  } else if (realtimeProvider === 'openai') {
    if (isMissingEnv(openAIRealtimeToken)) {
      missing.push('VITE_OPENAI_REALTIME_TOKEN')
    }
  } else {
    missing.push(
      'VITE_REALTIME_PROVIDER must be qwen, openai or gemini',
    )
  }

  return missing
})

const activeMissingConfig = computed(() => {
  return isRealtimeMode.value
    ? [...missingSpatiusConfig.value, ...missingRealtimeConfig.value]
    : missingSpatiusConfig.value
})

const readyToRecord = computed(() => {
  return avatarStatus.value === 'Connected' && realtimeStatus.value === 'Connected' && !recording.value
})

function selectAudioSource(source: AudioSource): void {
  audioSource.value = source
  if (source === 'sample') {
    status.value = 'Sample audio selected. Connect the avatar and send the bundled PCM file.'
  } else {
    status.value = 'Realtime conversation selected. Connect all services, then hold to talk.'
  }
}

function formatAvatarError(error: unknown): string {
  console.error('[AvatarKit error]', error)

  if (error instanceof Error) {
    return error.message
  }

  if (error && typeof error === 'object') {
    const value = error as {
      code?: unknown
      message?: unknown
    }

    const code =
      typeof value.code === 'string' ? value.code : ''

    const message =
      typeof value.message === 'string' ? value.message : ''

    if (code || message) {
      return [code, message].filter(Boolean).join(': ')
    }
  }

  return String(error || 'Failed to connect avatar')
}

function waitForAnimationChannel(controller: AvatarController): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    let lastError: string | null = null

    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      window.clearTimeout(timeoutId)
      if (error) reject(error)
      else resolve()
    }

    const timeoutId = window.setTimeout(() => {
      finish(new Error(lastError ?? 'Timed out waiting for animation channel'))
    }, CONNECTION_TIMEOUT_MS)

    controller.onConnectionState = (state) => {
      avatarStatus.value = state === ConnectionState.connected ? 'Connected' : String(state)

      if (state === ConnectionState.connected) {
        finish()
      } else if (state === ConnectionState.failed) {
        window.setTimeout(() => {
          finish(new Error(lastError ?? 'Failed to connect to animation channel'))
        }, 100)
      }
    }

    controller.onError = (error) => {
      lastError = formatAvatarError(error)
      finish(new Error(lastError))
    }
  })
}

async function requestSessionToken(): Promise<string> {
  const response = await fetch(
    `${backendBaseUrl}/session-token`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        appId,
      }),
    },
  )

  const data = await response.json() as {
    sessionToken?: string
    error?: string
  }

  if (!response.ok) {
    throw new Error(
      data.error ||
      `Session Token 请求失败：${response.status}`,
    )
  }

  if (!data.sessionToken) {
    throw new Error('后端没有返回 Session Token')
  }

  return data.sessionToken
}

async function connectAvatar(): Promise<void> {
  if (missingSpatiusConfig.value.length) {
    status.value = 'Fill the missing Spatius .env values first.'
    return
  }
  if (connectingAvatar.value || avatarStatus.value === 'Connected') return

  connectingAvatar.value = true

  try {
    status.value = '正在获取安全 Session Token...'
    sessionToken = await requestSessionToken()
    status.value = 'Initializing AvatarKit...'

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
    const mountEl = container.value
    if (!mountEl) throw new Error('Avatar container is not ready')

    if (!avatarView) {
      status.value = 'Loading avatar...'
      const avatar = await AvatarManager.shared.load(avatarId)
      avatarView = new AvatarView(avatar, mountEl)
    }

    const controller = avatarView.controller
    status.value = 'Connecting to Motion Server...'
    await controller.initializeAudioContext()
    const animationChannelReady = waitForAnimationChannel(controller)
    await Promise.all([controller.start(), animationChannelReady])

    status.value = 'Avatar connected.'
  } catch (error) {
    avatarStatus.value = 'Failed'
    status.value = error instanceof Error ? error.message : 'Failed to connect avatar'
  } finally {
    connectingAvatar.value = false
  }
}

async function connectRealtime(): Promise<void> {
  if (missingRealtimeConfig.value.length) {
    status.value = 'Fill the missing realtime provider .env values first.'
    return
  }
  if (connectingRealtime.value || realtimeClient?.connected) return

  connectingRealtime.value = true

  try {
    realtimeStatus.value = 'Connecting'
    const handlers: RealtimeHandlers = {
      onConnected: () => {
        realtimeStatus.value = 'Connected'
      },
      onDisconnected: () => {
        realtimeStatus.value = 'Disconnected'
      },
      onStatus: (message) => {
        status.value = message
      },
      onError: (message) => {
        status.value = message
        realtimeStatus.value = 'Error'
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
      onAssistantTextDelta: (delta) => {
        assistantText.value += delta
      },
      onAssistantTextDone: () => {
        const text = assistantText.value.trim()
        const latest = transcriptHistory.value[transcriptHistory.value.length - 1]

        if (text && latest !== text) {
          transcriptHistory.value.push(text)
        }
      },
      onInputCommitted: () => {
        status.value = 'Audio committed. Waiting for response...'
      },
    }

    if (realtimeProvider === 'qwen') {
      realtimeClient = new QwenRealtimeClient(
    	{
    	  proxyUrl: qwenProxyUrl,
    	  voice: qwenVoice,
    	  instructions: interviewInstructions.value,
    	},
    	handlers,
      )
    } else if (realtimeProvider === 'gemini') {
      realtimeClient = new GeminiLiveClient(
        {
          apiKey: geminiApiKey,
          model: geminiModel,
          instructions: interviewInstructions.value,
          apiVersion: geminiApiVersion,
        },
        handlers,
      )
    } else {
      realtimeClient = new OpenAIRealtimeClient(
        {
          token: openAIRealtimeToken,
          model: openAIRealtimeModel,
          voice: realtimeVoice,
          instructions: interviewInstructions.value,
        },
        handlers,
      )
    }

    await realtimeClient.connect()
  } catch (error) {
    realtimeStatus.value = 'Failed'
    status.value = error instanceof Error ? error.message : 'Failed to connect realtime model'
  } finally {
    connectingRealtime.value = false
  }
}

async function connectRealtimeFlow(): Promise<void> {
  await connectAvatar()
  if (avatarStatus.value === 'Connected') {
    await connectRealtime()
  }
}

async function downloadSampleAudio(): Promise<ArrayBuffer> {
  const response = await fetch(QUICKSTART_AUDIO_URL)
  if (!response.ok) {
    throw new Error(`Failed to download sample audio (${response.status})`)
  }
  return response.arrayBuffer()
}

async function sendSampleAudio(): Promise<void> {
  if (avatarStatus.value !== 'Connected') {
    await connectAvatar()
  }
  if (!avatarView || avatarStatus.value !== 'Connected' || sendingSample.value) return

  sendingSample.value = true
  try {
    status.value = 'Sending bundled PCM audio...'
    pendingAvatarAudio = null
    const audioData = await downloadSampleAudio()
    avatarView.controller.send(audioData, true)
    status.value = 'Sample audio sent. The avatar should speak with lip sync.'
  } catch (error) {
    status.value = error instanceof Error ? error.message : 'Failed to send sample audio'
  } finally {
    sendingSample.value = false
  }
}

function sendAvatarAudioChunk(chunk: ArrayBuffer): void {
  if (!avatarView) return

  const avatarAudio = resamplePcm16Mono(chunk, REALTIME_OUTPUT_SAMPLE_RATE, AVATAR_INPUT_SAMPLE_RATE)

  if (pendingAvatarAudio) {
    avatarView.controller.send(pendingAvatarAudio, false)
  }

  pendingAvatarAudio = avatarAudio
}

function finishAvatarAudioTurn(): void {
  if (pendingAvatarAudio && avatarView) {
    avatarView.controller.send(pendingAvatarAudio, true)
  }
  pendingAvatarAudio = null
}

async function startRecording(): Promise<void> {
  if (!avatarView || !realtimeClient?.connected) {
    status.value = 'Click Connect all before holding to talk.'
    return
  }
  if (!avatarView || !realtimeClient?.connected || recording.value) return

  try {
    if (responding.value) {
      realtimeClient.cancelResponse()
      avatarView.controller.interrupt()
      pendingAvatarAudio = null
      responding.value = false
    }

    assistantText.value = ''
    recorder = new MicrophonePcmRecorder(realtimeClient.inputSampleRate)
    await recorder.start((pcm16) => {
      realtimeClient?.appendInputAudio(pcm16)
    })

    recording.value = true
    status.value = 'Recording microphone audio. Release the button to ask.'
  } catch (error) {
    status.value = error instanceof Error ? error.message : 'Failed to start microphone recording'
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
  status.value = 'Generating avatar response...'
}

const interviewRoundCount = computed(() => transcriptHistory.value.length)

const completionScore = computed(() =>
  Math.min(100, 60 + interviewRoundCount.value * 8),
)

function beginInterview(): void {
  reportVisible.value = false
  transcriptHistory.value = []
  assistantText.value = ''
  status.value = '正在启动专属 AI 模拟面试...'
  void connectRealtimeFlow()
}

function finishInterview(): void {
  if (recording.value) {
    stopRecording()
  }

  reportVisible.value = true
  status.value = '本次模拟面试已结束，练习小结已生成。'
}

function restartInterview(): void {
  reportVisible.value = false
  transcriptHistory.value = []
  assistantText.value = ''
  status.value = '可以开始新一轮模拟面试。'
}

async function dispose(): Promise<void> {
  recorder?.stop()
  recorder = null
  realtimeClient?.close()
  realtimeClient = null
  avatarView?.controller.close()
  avatarView?.dispose()
  avatarView = null
}

onBeforeUnmount(() => {
  void dispose()
})
</script>

<template>
  <main class="app-page">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark">F</div>
        <div>
          <strong>FaceHire</strong>
          <span>AI 数字人面试陪练</span>
        </div>
      </div>
      <div class="top-status">
        <span class="live-dot" />
        Spatius 实时数字人
      </div>
    </header>

    <section class="hero">
      <div>
        <p class="eyebrow">REALTIME AI INTERVIEW</p>
        <h1>和 AI 面试官，完成一次接近真实的面试演练</h1>
        <p>
          填写目标岗位和岗位描述，由数字人进行实时追问。支持语音打断、实时字幕和练习小结。
        </p>
      </div>
      <div class="hero-badge">
        <strong>实时语音</strong>
        <span>Qwen Audio · Spatius AvatarKit</span>
      </div>
    </section>

    <section class="workspace">
      <aside class="setup-card">
        <div class="section-heading">
          <span>01</span>
          <div>
            <h2>面试设置</h2>
            <p>告诉面试官你想练习的岗位</p>
          </div>
        </div>

        <label class="field">
          <span>目标岗位</span>
          <input v-model="jobTitle" type="text" placeholder="例如：产品经理" />
        </label>

        <label class="field">
          <span>岗位描述 / JD</span>
          <textarea
            v-model="jobDescription"
            rows="6"
            placeholder="粘贴岗位职责、任职要求或你想重点练习的内容"
          />
        </label>

        <button
          class="primary start-button"
          :disabled="connectingAvatar || connectingRealtime || activeMissingConfig.length > 0"
          @click="beginInterview"
        >
          {{
            avatarStatus === 'Connected' && realtimeStatus === 'Connected'
              ? '面试已连接'
              : connectingAvatar || connectingRealtime
                ? '正在连接...'
                : '开始模拟面试'
          }}
        </button>

        <div v-if="activeMissingConfig.length" class="config-warning">
          配置缺失：{{ activeMissingConfig.join(', ') }}
        </div>

        <div class="service-status">
          <div>
            <span class="status-label">数字人</span>
            <strong :class="{ online: avatarStatus === 'Connected' }">
              {{ avatarStatus === 'Connected' ? '已连接' : avatarStatus }}
            </strong>
          </div>
          <div>
            <span class="status-label">AI 面试官</span>
            <strong :class="{ online: realtimeStatus === 'Connected' }">
              {{ realtimeStatus === 'Connected' ? '已连接' : realtimeStatus }}
            </strong>
          </div>
        </div>
      </aside>

      <section class="interview-card">
        <div class="interview-header">
          <div>
            <span class="interviewer-label">AI INTERVIEWER</span>
            <h2>{{ jobTitle || '模拟面试' }}</h2>
          </div>
          <span class="model-chip">Qwen Realtime</span>
        </div>

        <div class="avatar-wrap">
          <div ref="container" class="avatar-stage" />
          <div class="avatar-overlay">
            <span
              class="connection-pill"
              :class="{ connected: avatarStatus === 'Connected' }"
            >
              <i />
              {{ avatarStatus === 'Connected' ? '面试官在线' : '等待连接' }}
            </span>
          </div>
        </div>

        <div class="caption-box" aria-live="polite">
          <span>AI 面试官</span>
          <p>
            {{
              assistantText ||
              (realtimeStatus === 'Connected'
                ? '按住下方按钮开始回答，松开后 AI 面试官会继续提问。'
                : '完成左侧设置后，点击“开始模拟面试”。')
            }}
          </p>
        </div>

        <div class="interview-controls">
          <button
            class="mic-button"
            :class="{ recording }"
            :disabled="
              activeMissingConfig.length > 0 ||
              connectingAvatar ||
              connectingRealtime ||
              (!recording && !readyToRecord)
            "
            @pointerdown="startRecording"
            @pointerup="stopRecording"
            @pointerleave="stopRecording"
            @pointercancel="stopRecording"
          >
            <span class="mic-icon">●</span>
            {{
              recording
                ? '松开发送回答'
                : readyToRecord
                  ? '按住回答'
                  : '请先开始面试'
            }}
          </button>

          <button
            class="finish-button"
            :disabled="avatarStatus !== 'Connected'"
            @click="finishInterview"
          >
            结束面试
          </button>
        </div>

        <p class="interaction-tip">
          AI 说话时可直接按住回答进行打断 · {{ status }}
        </p>
      </section>

      <aside class="transcript-card">
        <div class="section-heading compact">
          <span>02</span>
          <div>
            <h2>面试记录</h2>
            <p>实时字幕与练习进度</p>
          </div>
        </div>

        <div class="round-summary">
          <div>
            <strong>{{ interviewRoundCount }}</strong>
            <span>已完成轮次</span>
          </div>
          <div>
            <strong>{{ avatarStatus === 'Connected' ? 'LIVE' : '--' }}</strong>
            <span>当前状态</span>
          </div>
        </div>

        <div class="transcript-list">
          <div v-if="transcriptHistory.length === 0" class="empty-transcript">
            面试官的提问与反馈会显示在这里。
          </div>

          <article
            v-for="(text, index) in transcriptHistory"
            :key="index"
            class="transcript-message"
          >
            <div class="message-avatar">AI</div>
            <div>
              <span>第 {{ index + 1 }} 轮</span>
              <p>{{ text }}</p>
            </div>
          </article>

          <article
            v-if="assistantText && transcriptHistory[transcriptHistory.length - 1] !== assistantText"
            class="transcript-message current"
          >
            <div class="message-avatar">AI</div>
            <div>
              <span>正在生成</span>
              <p>{{ assistantText }}</p>
            </div>
          </article>
        </div>

        <section v-if="reportVisible" class="report-panel">
          <div class="report-title">
            <div>
              <span>练习小结 · Demo</span>
              <h3>本次面试已完成</h3>
            </div>
            <strong>{{ completionScore }}</strong>
          </div>

          <div class="score-bar">
            <i :style="{ width: completionScore + '%' }" />
          </div>

          <ul>
            <li>已围绕“{{ jobTitle || '目标岗位' }}”完成 {{ interviewRoundCount }} 轮交流。</li>
            <li>建议回答时使用 STAR 结构，补充具体数据、个人贡献和结果。</li>
            <li>再次练习时，可在 JD 中加入更具体的任职要求以获得针对性追问。</li>
          </ul>

          <button class="restart-button" @click="restartInterview">
            再练一次
          </button>
        </section>
      </aside>
    </section>

    <footer>
      Powered by Spatius AvatarKit · Qwen Audio Realtime
    </footer>
  </main>
</template>
