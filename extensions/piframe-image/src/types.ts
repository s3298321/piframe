export type ThemeId = 'bond' | 'panda' | 'system'
export type EffectiveAppearance = 'dark' | 'light'

export interface ThemeState {
  theme: ThemeId
  effectiveAppearance: EffectiveAppearance
  reducedTransparency: boolean
}

export interface FileStatResult {
  path: string
  name: string
  extension: string
  size: number
  mtimeMs: number
  hash: string
}

export interface ExtensionFilesApi {
  stat?: (relPath: string) => Promise<FileStatResult>
  getAssetUrl: (relPath: string) => Promise<string>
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
  readonly files: ExtensionFilesApi
  readonly header?: FileHandlerHeaderApi
  readonly onExternalChange?: (handler: () => void) => () => void
  readonly onThemeChange?: (handler: (theme: ThemeState) => void) => () => void
}

export type ImageBackdropMode = 'checkerboard' | 'light' | 'dark'

export interface ImageMetadata {
  width: number
  height: number
  size: number | null
}
