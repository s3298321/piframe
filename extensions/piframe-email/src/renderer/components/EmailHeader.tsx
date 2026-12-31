import type { JSX, RefObject } from 'react'
import {
  Badge,
  Button,
  IconButton,
  PillBar,
  SearchInput,
  SegmentedControl,
  type SegmentedOption
} from '@piframe/ui/react'
import type {
  EmailAccountView,
  EmailSyncStatusSnapshot,
  EmailViewFilter
} from '../../shared/types'
import { SyncStatusPopover } from './SyncStatusPopover'

export type PrimaryEmailView = Exclude<EmailViewFilter, 'trash'>

const VIEW_OPTIONS: ReadonlyArray<SegmentedOption<PrimaryEmailView>> = [
  { value: 'inbox', label: 'Inbox', ariaLabel: 'Inbox view' },
  { value: 'unread', label: 'Unread', ariaLabel: 'Unread view' },
  { value: 'starred', label: 'Starred', ariaLabel: 'Starred view' },
  { value: 'sent', label: 'Sent', ariaLabel: 'Sent view' },
  { value: 'drafts', label: 'Drafts', ariaLabel: 'Drafts view' },
  { value: 'archive', label: 'Archive', ariaLabel: 'Archive view' }
]

const FOLDER_LABELS: Record<EmailViewFilter, string> = {
  inbox: 'Inbox',
  unread: 'Unread',
  starred: 'Starred',
  sent: 'Sent',
  drafts: 'Drafts',
  archive: 'Archive',
  trash: 'Trash'
}

export interface EmailHeaderProps {
  folder: EmailViewFilter
  activeAccount: EmailAccountView | null
  unreadCount: number
  sidebarOpen: boolean
  searchOpen: boolean
  searchQuery: string
  searchInputRef: RefObject<HTMLInputElement | null>
  accounts: EmailAccountView[]
  syncStatus: EmailSyncStatusSnapshot
  syncingNow: boolean
  onToggleSidebar: () => void
  onFolderChange: (folder: EmailViewFilter) => void
  onToggleSearch: () => void
  onSearchChange: (query: string) => void
  onCompose: () => void
  onSyncNow: () => void
  onOpenExternal: (url: string) => Promise<void>
  onOpenSettings: (tab?: string) => void
}

export function EmailHeader({
  folder,
  activeAccount,
  unreadCount,
  sidebarOpen,
  searchOpen,
  searchQuery,
  searchInputRef,
  accounts,
  syncStatus,
  syncingNow,
  onToggleSidebar,
  onFolderChange,
  onToggleSearch,
  onSearchChange,
  onCompose,
  onSyncNow,
  onOpenExternal,
  onOpenSettings
}: EmailHeaderProps): JSX.Element {
  const folderLabel = FOLDER_LABELS[folder]
  const headingLabel = activeAccount ? `${activeAccount.name} · ${folderLabel}` : folderLabel
  const showSearchInput = searchOpen || searchQuery.length > 0
  const segmentedValue: PrimaryEmailView = folder === 'trash' ? 'inbox' : folder

  return (
    <header className="mail-header" aria-label="Email toolbar">
      <div className="mail-header-left">
        <PillBar className="mail-header-pill mail-header-pill--nav">
          <IconButton
            icon="panelLeft"
            size="sm"
            active={sidebarOpen}
            aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            aria-pressed={sidebarOpen}
            tooltip={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            onClick={onToggleSidebar}
          />
          <span className="mail-pill-sep" aria-hidden="true" />
          <span className="mail-header-label" title={headingLabel}>
            {headingLabel}
          </span>
          {unreadCount > 0 && (
            <Badge tone="accent" className="mail-header-unread">
              {unreadCount}
            </Badge>
          )}
        </PillBar>
      </div>

      <div className="mail-header-center">
        <SegmentedControl
          variant="glass"
          value={segmentedValue}
          options={VIEW_OPTIONS}
          ariaLabel="Email folder view"
          onChange={onFolderChange}
        />
      </div>

      <div className="mail-header-right">
        <PillBar className="mail-header-pill">
          {showSearchInput ? (
            <SearchInput
              ref={searchInputRef}
              value={searchQuery}
              placeholder="Search mail…"
              aria-label="Search email"
              wrapperClassName="mail-header-search"
              onValueChange={onSearchChange}
              onClear={() => onSearchChange('')}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  onSearchChange('')
                  if (searchOpen) onToggleSearch()
                }
              }}
            />
          ) : (
            <IconButton
              icon="search"
              size="sm"
              aria-label="Search email"
              tooltip="Search (/)"
              onClick={onToggleSearch}
            />
          )}
          <span className="mail-pill-sep" aria-hidden="true" />
          <SyncStatusPopover
            status={syncStatus}
            accounts={accounts}
            syncingNow={syncingNow}
            onSyncNow={onSyncNow}
            onOpenExternal={onOpenExternal}
            onOpenSettings={onOpenSettings}
          />
          <Button variant="ghost" size="sm" icon="edit" onClick={onCompose}>
            Compose
          </Button>
        </PillBar>
      </div>
    </header>
  )
}
