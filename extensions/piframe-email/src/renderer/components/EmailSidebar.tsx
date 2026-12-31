import { useState, type FormEvent, type JSX } from 'react'
import {
  Badge,
  Button,
  Dialog,
  Field,
  Icon,
  IconButton,
  Input,
  Textarea
} from '@piframe/ui/react'
import {
  ACCOUNT_COLORS,
  type EmailAccountView,
  type EmailViewFilter
} from '../../shared/types'
import type { UpdateAccountPatch } from '../state/useEmailData'

function FolderGlyph({ folder }: { folder: EmailViewFilter }): JSX.Element {
  if (folder === 'archive') return <Icon name="archive" size={14} />
  if (folder === 'trash') return <Icon name="trash" size={14} />
  if (folder === 'drafts') return <Icon name="fileText" size={14} />
  if (folder === 'unread') return <Icon name="mail" size={14} />
  if (folder === 'starred') {
    return (
      <svg
        className="mail-glyph"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
    )
  }
  if (folder === 'sent') {
    return (
      <svg
        className="mail-glyph"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <line x1="22" y1="2" x2="11" y2="13" />
        <polygon points="22 2 15 22 11 13 2 9 22 2" />
      </svg>
    )
  }
  return (
    <svg
      className="mail-glyph"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </svg>
  )
}

const FOLDER_ITEMS: ReadonlyArray<{ id: EmailViewFilter; label: string }> = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
  { id: 'sent', label: 'Sent' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'archive', label: 'Archive' },
  { id: 'trash', label: 'Trash' }
]

interface EditAccountForm {
  id: string
  name: string
  color: string
  signature: string
}

export interface EmailSidebarProps {
  folder: EmailViewFilter
  accounts: EmailAccountView[]
  focusedAccountId: string | null
  folderCounts: Record<EmailViewFilter, number>
  totalUnreadCount: number
  onSelectAllInboxes: () => void
  onSelectAccount: (accountId: string) => void
  onToggleAccountVisibility: (account: EmailAccountView) => void
  onUpdateAccount: (id: string, patch: UpdateAccountPatch) => Promise<EmailAccountView>
  onSelectFolder: (folder: EmailViewFilter) => void
  onOpenSettings: (tab?: string) => void
  onError?: (err: unknown) => void
}

export function EmailSidebar({
  folder,
  accounts,
  focusedAccountId,
  folderCounts,
  totalUnreadCount,
  onSelectAllInboxes,
  onSelectAccount,
  onToggleAccountVisibility,
  onUpdateAccount,
  onSelectFolder,
  onOpenSettings,
  onError
}: EmailSidebarProps): JSX.Element {
  const [editForm, setEditForm] = useState<EditAccountForm | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const openEdit = (acc: EmailAccountView): void => {
    setFormError(null)
    setEditForm({
      id: acc.id,
      name: acc.name,
      color: acc.color,
      signature: acc.signature ?? ''
    })
  }

  const handleSave = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!editForm) return
    const name = editForm.name.trim()
    if (!name) {
      setFormError('Account name is required.')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      await onUpdateAccount(editForm.id, {
        name,
        color: editForm.color,
        signature: editForm.signature
      })
      setEditForm(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setFormError(msg)
      onError?.(err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <aside className="mail-sidebar" aria-label="Email sidebar">
      <section className="mail-sidebar-section" aria-label="Accounts">
        <div className="mail-sidebar-head">
          <span className="mail-sidebar-label">Accounts</span>
          <IconButton
            icon="plus"
            size="sm"
            aria-label="Add email account"
            tooltip="Manage accounts in Settings"
            onClick={() => onOpenSettings('ext:piframe-email:email')}
          />
        </div>

        <div className="mail-nav-list">
          <div
            className={`mail-nav-row${focusedAccountId === null && folder === 'inbox' ? ' is-active' : ''}`}
          >
            <button type="button" className="mail-nav-btn" onClick={onSelectAllInboxes}>
              <FolderGlyph folder="inbox" />
              <span className="mail-nav-name">All Inboxes</span>
            </button>
            {totalUnreadCount > 0 && <Badge tone="accent">{totalUnreadCount}</Badge>}
          </div>

          {accounts.length === 0 && (
            <div className="mail-empty-inline">No accounts configured yet.</div>
          )}

          {accounts.map((acc) => {
            const visible = acc.visible !== false
            const focused = focusedAccountId === acc.id
            const isLinked = Boolean(acc.binding?.enabled && acc.binding.serverName)
            return (
              <div key={acc.id} className={`mail-nav-row${focused ? ' is-active' : ''}`}>
                <button
                  type="button"
                  className="mail-account-dot-btn"
                  aria-label={`Toggle visibility for ${acc.name}`}
                  aria-pressed={visible}
                  title={visible ? 'Hide from All Inboxes' : 'Show in All Inboxes'}
                  onClick={() => onToggleAccountVisibility(acc)}
                >
                  <span
                    className={`mail-list-swatch${visible ? '' : ' is-hidden'}`}
                    style={{
                      backgroundColor: visible ? acc.color : 'transparent',
                      borderColor: acc.color
                    }}
                    aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  className="mail-nav-btn"
                  onClick={() => onSelectAccount(acc.id)}
                >
                  <span className="mail-nav-text">
                    <span className="mail-nav-name">{acc.name}</span>
                    {acc.email && <span className="mail-nav-sub">{acc.email}</span>}
                  </span>
                </button>
                {acc.unreadCount > 0 && <Badge>{acc.unreadCount}</Badge>}
                {isLinked && (
                  <span
                    className="mail-list-sync-icon"
                    title={`Synced via ${acc.binding!.serverName}`}
                  >
                    <Icon name="connect" size={12} />
                  </span>
                )}
                <div className="mail-list-actions">
                  <IconButton
                    icon="edit"
                    size="sm"
                    aria-label={`Edit account ${acc.name}`}
                    onClick={() => openEdit(acc)}
                  />
                </div>
              </div>
            )
          })}
        </div>
      </section>

      <section className="mail-sidebar-section" aria-label="Folders">
        <div className="mail-sidebar-head">
          <span className="mail-sidebar-label">Folders</span>
        </div>

        <div className="mail-nav-list">
          {FOLDER_ITEMS.map((item) => {
            const active = folder === item.id
            const count = folderCounts[item.id] ?? 0
            return (
              <div key={item.id} className={`mail-nav-row${active ? ' is-active' : ''}`}>
                <button
                  type="button"
                  className="mail-nav-btn"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onSelectFolder(item.id)}
                >
                  <FolderGlyph folder={item.id} />
                  <span className="mail-nav-name">{item.label}</span>
                </button>
                {count > 0 && <span className="mail-nav-count">{count}</span>}
              </div>
            )
          })}
        </div>
      </section>

      {editForm && (
        <Dialog
          className="mail-dialog pf-sheet-controls"
          ariaLabel="Edit account"
          onClose={() => setEditForm(null)}
        >
          <form className="mail-dialog-form" onSubmit={(e) => void handleSave(e)}>
            <div className="mail-dialog-head">
              <h2 className="mail-dialog-title">Edit Account</h2>
              <IconButton
                icon="close"
                size="sm"
                aria-label="Close"
                onClick={() => setEditForm(null)}
              />
            </div>

            <Field label="Name" error={formError ?? undefined}>
              <Input
                value={editForm.name}
                onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                autoFocus
              />
            </Field>

            <Field label="Color">
              <div className="mail-swatch-picker">
                {ACCOUNT_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Color ${color}`}
                    aria-pressed={editForm.color === color}
                    className={`mail-swatch-option${editForm.color === color ? ' is-active' : ''}`}
                    style={{ backgroundColor: color }}
                    onClick={() => setEditForm({ ...editForm, color })}
                  />
                ))}
              </div>
            </Field>

            <Field label="Signature (optional)">
              <Textarea
                rows={3}
                value={editForm.signature}
                onChange={(e) => setEditForm({ ...editForm, signature: e.target.value })}
                placeholder="Sent from piframe"
              />
            </Field>

            <div className="mail-dialog-footer">
              <span />
              <div className="mail-dialog-footer-group">
                <Button variant="ghost" onClick={() => setEditForm(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={saving}>
                  {saving ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </div>
          </form>
        </Dialog>
      )}
    </aside>
  )
}
