export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

export interface PendingChatBlockRequest {
  requestId: string
  sessionId: string
  requestType: string
  toolCallId?: string
  payload: unknown
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: { extensionId: string; event: string; payload?: unknown }) => void) => () => void
}

export interface ChatBlockContext {
  readonly kind: 'chatBlock'
  readonly extensionId: string
  readonly mode: 'pending' | 'tool' | 'custom'
  readonly sessionId: string | null
  readonly toolCallId?: string
  readonly toolName?: string
  readonly args?: Record<string, unknown>
  readonly details?: unknown
  readonly status?: 'running' | 'done' | 'error' | 'blocked'
  readonly customType?: string
  readonly customData?: unknown
  readonly text?: string
  readonly request?: PendingChatBlockRequest
  readonly theme?: ThemeState
  readonly rpc?: ExtensionRpcApi
  readonly respond?: (value: unknown) => Promise<boolean>
  readonly cancel?: () => Promise<boolean>
}

export interface NormalizedOption {
  label: string
  description?: string
}

export interface NormalizedQuestion {
  id: string
  header?: string
  question: string
  options: NormalizedOption[]
  multiSelect: boolean
  allowCustom: boolean
  placeholder?: string
  required: boolean
}

export interface AskQuestionsPromptPayload {
  title?: string
  description?: string
  questions: NormalizedQuestion[]
}

export interface QuestionAnswer {
  questionId: string
  header?: string
  question: string
  selected: string[]
  customText?: string
  skipped?: boolean
  values: string[]
}

export interface AskQuestionsToolDetails {
  title?: string
  description?: string
  questions: NormalizedQuestion[]
  answers: QuestionAnswer[]
  cancelled: boolean
  unavailableReason?: string
}

export interface SubmittedAnswerMap {
  [questionId: string]: {
    selected: string[]
    customText?: string
    skipped?: boolean
  }
}
