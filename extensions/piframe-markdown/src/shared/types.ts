export type ThemeId = 'bond' | 'panda' | 'system'
export type EffectiveAppearance = 'dark' | 'light'

export interface ThemeState {
  theme: ThemeId
  effectiveAppearance: EffectiveAppearance
  reducedTransparency: boolean
}

export type TextLayout = 'thin' | 'wide'

export type SketchMarkKind = 'brush' | 'rectangle' | 'circle' | 'arrow'
export type SketchPoint = [number, number]

export interface SketchMark {
  kind: SketchMarkKind
  width: number
  points: SketchPoint[]
}

export interface SketchData {
  version: 1
  width: number
  height: number
  marks: SketchMark[]
}

export interface SketchColors {
  background: string
  brush: string
}

export interface SketchSettings {
  width: number
  height: number
  shortcut: string
}

export const DEFAULT_SKETCH_SETTINGS: SketchSettings = {
  width: 450,
  height: 300,
  shortcut: 'Mod-e'
}

export interface MarkdownExtensionSettings {
  assetsDir: string
  textLayout: TextLayout
  showLineNumbers: boolean
  sketch: SketchSettings
}

export const DEFAULT_MARKDOWN_SETTINGS: MarkdownExtensionSettings = {
  assetsDir: '.assets',
  textLayout: 'thin',
  showLineNumbers: false,
  sketch: DEFAULT_SKETCH_SETTINGS
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
}

export interface FloatingAskOffer {
  quote: ChatQuote
  x: number
  y: number
  onAttach?: () => void
}

export interface FileStatResult {
  path: string
  name: string
  extension: string
  size: number
  mtimeMs: number
  hash: string
}

export interface FileTextResult extends FileStatResult {
  content: string
}

export interface FileBytesResult extends FileStatResult {
  bytes: Uint8Array
}

export type FileWriteResult =
  | {
      status: 'ok'
      mtimeMs: number
      hash: string
    }
  | {
      status: 'conflict'
      diskContent: string
      diskMtimeMs: number
      diskHash: string
    }

export type FileBinaryWriteResult =
  | {
      status: 'ok'
      mtimeMs: number
      hash: string
    }
  | {
      status: 'conflict'
      diskMtimeMs: number
      diskHash: string
    }

export interface ExtensionFilesApi {
  stat: (relPath: string) => Promise<FileStatResult>
  readText: (relPath: string) => Promise<FileTextResult>
  readBytes: (relPath: string) => Promise<FileBytesResult>
  writeText: (
    relPath: string,
    content: string,
    expectedHash?: string | null
  ) => Promise<FileWriteResult>
  writeBytes: (
    relPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null
  ) => Promise<FileBinaryWriteResult>
  getAssetUrl: (relPath: string) => Promise<string>
  delete?: (relPath: string) => Promise<void>
}

export type ExtensionSettingsScope = 'user' | 'project'
export type ExtensionSettingsReadScope = ExtensionSettingsScope | 'effective'

export interface PiframeExtensionSettingsChangedEvent {
  extensionId: string
  scope: ExtensionSettingsScope | 'secret'
  key?: string
}

export interface ExtensionSettingsApi {
  getAll: (scope?: ExtensionSettingsReadScope) => Promise<Record<string, unknown>>
  get: <T = unknown>(key: string, scope?: ExtensionSettingsReadScope) => Promise<T | undefined>
  set: (key: string, value: unknown, scope?: ExtensionSettingsScope) => Promise<void>
  delete: (key: string, scope?: ExtensionSettingsScope) => Promise<void>
  reset: (scope?: ExtensionSettingsScope) => Promise<void>
  onChange: (handler: (event: PiframeExtensionSettingsChangedEvent) => void) => () => void
}

export type SettingsTabId = 'providers' | 'appearance' | 'extensions' | 'about' | `ext:${string}:${string}`

export interface FileHandlerHeaderMenuItem {
  id: string
  label: string
  icon?: string
  hint?: string
  checked?: boolean
  checkType?: 'checkbox' | 'radio'
  hideCheck?: boolean
  closeOnSelect?: boolean
  disabled?: boolean
  danger?: boolean
  separatorBefore?: boolean
  className?: string
  onSelect: () => void
}

export interface FileHandlerHeaderApi {
  readonly actionsEl: HTMLDivElement
  setBadge: (label: string | null) => void
  setStatus: (text: string | null, tone?: 'muted' | 'dirty' | 'err') => void
  setMenuItems: (
    items: FileHandlerHeaderMenuItem[] | (() => FileHandlerHeaderMenuItem[])
  ) => void
}

export interface FileHandlerContext {
  readonly kind: 'fileHandler'
  readonly extensionId: string
  readonly projectPath: string
  readonly filePath: string
  readonly autoFocus?: boolean
  readonly externalChangeVersion: number
  readonly theme: ThemeState
  readonly textScale: number
  readonly files: ExtensionFilesApi
  readonly settings?: ExtensionSettingsApi
  readonly header?: FileHandlerHeaderApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
  }
  readonly onExternalChange: (handler: () => void) => () => void
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange?: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale?: (scale: number) => void
  readonly onRevealInFinder?: () => void
  readonly onOpenSettings?: (tab?: SettingsTabId) => void
}

export interface SettingsTabExtensionContext {
  readonly kind: 'settingsTab'
  readonly extensionId: string
  readonly tabId: string
  readonly tabKey: `ext:${string}:${string}`
  readonly projectPath: string | null
  readonly projectTrusted: boolean
  readonly theme: ThemeState
  readonly settings: ExtensionSettingsApi
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onOpenSettings: (tab?: SettingsTabId) => void
  readonly onClose: () => void
}
