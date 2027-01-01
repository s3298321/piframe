export type ThemeId = 'bond' | 'panda' | 'system'
export type EffectiveAppearance = 'dark' | 'light'

export interface ThemeState {
  theme: ThemeId
  effectiveAppearance: EffectiveAppearance
  reducedTransparency: boolean
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | 'code' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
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

export interface ExtensionFilesApi {
  stat?: (relPath: string) => Promise<FileStatResult>
  readText: (relPath: string) => Promise<FileTextResult>
  writeText: (
    relPath: string,
    content: string,
    expectedHash?: string | null
  ) => Promise<FileWriteResult>
  getAssetUrl?: (relPath: string) => Promise<string>
}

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
  readonly externalChangeVersion: number
  readonly theme: ThemeState
  readonly textScale?: number
  readonly files: ExtensionFilesApi
  readonly header?: FileHandlerHeaderApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
  }
  readonly onExternalChange?: (handler: () => void) => () => void
  readonly onThemeChange?: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange?: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale?: (scale: number) => void
  readonly onRevealInFinder?: () => void
  readonly onOpenSettings?: (tab?: 'providers' | 'extensions' | 'appearance' | 'about') => void
}

export interface FloatingAskOffer {
  quote: ChatQuote
  x: number
  y: number
  onAttach?: () => void
}

export type SvgViewMode = 'rendered' | 'code'
export type SvgBackdropMode = 'checkerboard' | 'light' | 'dark'
