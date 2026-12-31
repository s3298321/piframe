// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_EMAIL_CHANGED,
  EVENT_EMAIL_DRAFT_CHANGED,
  EXTENSION_ID,
  type ChatBlockExtensionContext,
  type EmailAccountView,
  type EmailDraft
} from '../src/shared/types'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

type RpcEventPayload = { extensionId: string; event: string; payload?: unknown }
type RpcEventHandler = (event: RpcEventPayload) => void

interface MockHarness {
  ctx: ChatBlockExtensionContext
  rpcCall: ReturnType<typeof vi.fn>
  emitEvent: (event: string, payload?: unknown, extensionId?: string) => Promise<void>
  unsubscribeSpy: ReturnType<typeof vi.fn>
}

const DEFAULT_ACCOUNTS: EmailAccountView[] = [
  {
    id: 'acc_personal',
    name: 'Personal',
    email: 'sergei@personal.example',
    color: '#5ea8ff',
    visible: true,
    isDefault: true,
    unreadCount: 2,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z'
  },
  {
    id: 'acc_work',
    name: 'Work',
    email: 'sergei@work.example',
    color: '#78bd91',
    visible: true,
    isDefault: false,
    unreadCount: 5,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z'
  }
]

function makeDraft(overrides: Partial<EmailDraft> = {}): EmailDraft {
  return {
    id: 'drf_123',
    accountId: 'acc_personal',
    to: [{ name: 'Alice', email: 'alice@example.com' }],
    cc: [{ email: 'bob@example.com' }],
    bcc: [],
    subject: 'Q1 Roadmap Review',
    body: 'Hi Alice,\n\nSharing the updated roadmap for review.\n\nBest,\nSergei',
    status: 'draft',
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:05:00.000Z',
    ...overrides
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createMockHarness(
  options: {
    draft?: EmailDraft | null
    account?: EmailAccountView | null
    args?: Record<string, unknown>
    status?: ChatBlockExtensionContext['status']
    detailsOverride?: unknown
    rpcImpl?: (method: string, params?: unknown) => Promise<unknown>
  } = {}
): MockHarness {
  const listeners = new Set<RpcEventHandler>()
  const unsubscribeSpy = vi.fn()
  const draft = options.draft === undefined ? makeDraft() : options.draft
  const account = options.account === undefined ? DEFAULT_ACCOUNTS[0] : options.account

  const rpcCall = vi.fn(async (method: string, params?: unknown) => {
    if (options.rpcImpl) {
      return await options.rpcImpl(method, params)
    }
    switch (method) {
      case 'email.getDraft':
        return draft
      case 'email.listAccounts':
        return DEFAULT_ACCOUNTS
      case 'email.updateDraft':
        return {
          ...(draft ?? makeDraft()),
          ...(params as Record<string, unknown>)
        }
      case 'email.sendDraft': {
        const sentAt = '2026-12-31T05:30:00.000Z'
        return {
          draft: {
            ...(draft ?? makeDraft()),
            status: 'sent',
            sentAt,
            sentMessageId: 'msg_sent_1'
          },
          sentMessage: { id: 'msg_sent_1' }
        }
      }
      case 'email.deleteDraft':
        return {
          deleted: true,
          draft: {
            ...(draft ?? makeDraft()),
            status: 'discarded',
            updatedAt: '2026-12-31T05:31:00.000Z'
          }
        }
      case 'email.openInWorkspace':
        return { ok: true }
      default:
        throw new Error(`Unexpected RPC call: ${method}`)
    }
  })

  const details =
    'detailsOverride' in options
      ? options.detailsOverride
      : draft
        ? { draft, account }
        : undefined

  const ctx: ChatBlockExtensionContext = {
    kind: 'chatBlock',
    extensionId: EXTENSION_ID,
    mode: 'tool',
    sessionId: 'sess_1',
    toolCallId: 'tc_1',
    toolName: 'email_create_draft',
    args: options.args,
    details,
    status: options.status ?? 'done',
    rpc: {
      call: rpcCall as ChatBlockExtensionContext['rpc']['call'],
      onEvent: (handler) => {
        listeners.add(handler)
        return () => {
          listeners.delete(handler)
          unsubscribeSpy()
        }
      }
    },
    settings: {
      getAll: vi.fn(async () => ({})),
      get: vi.fn(async () => undefined),
      set: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
      reset: vi.fn(async () => undefined)
    }
  }

  const emitEvent = async (event: string, payload?: unknown, extensionId = EXTENSION_ID) => {
    await act(async () => {
      for (const listener of Array.from(listeners)) {
        listener({ extensionId, event, payload })
      }
      await Promise.resolve()
    })
  }

  return { ctx, rpcCall, emitEvent, unsubscribeSpy }
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find(
    (btn) => btn.textContent?.trim() === label
  ) as HTMLButtonElement | undefined
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  if (el instanceof HTMLSelectElement) {
    // React listens to change directly on select.
  } else {
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

describe('EmailDraftBlock chat block', () => {
  let container: HTMLDivElement
  let unmount: (() => void) | null

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    unmount = null
  })

  afterEach(() => {
    if (unmount) {
      act(() => {
        unmount?.()
      })
      unmount = null
    }
    container.remove()
    document.querySelectorAll('style#piframe-email-draft-block-styles').forEach((el) => el.remove())
    vi.restoreAllMocks()
  })

  async function mountBlock(ctx: ChatBlockExtensionContext, flush = true): Promise<void> {
    const mod = await import('../src/chat-block/draft-block')
    if (flush) {
      await act(async () => {
        unmount = mod.default(container, ctx)
        await Promise.resolve()
        await Promise.resolve()
      })
    } else {
      act(() => {
        unmount = mod.default(container, ctx)
      })
    }
  }

  it('renders initial preview immediately from ctx.details.draft before RPCs settle', async () => {
    const getDraftDeferred = createDeferred<EmailDraft | null>()
    const listAccountsDeferred = createDeferred<EmailAccountView[]>()
    const draft = makeDraft()

    const harness = createMockHarness({
      draft,
      account: DEFAULT_ACCOUNTS[0],
      rpcImpl: (method) => {
        if (method === 'email.getDraft') return getDraftDeferred.promise
        if (method === 'email.listAccounts') return listAccountsDeferred.promise
        return Promise.resolve(null)
      }
    })

    await mountBlock(harness.ctx, false)
    expect(container.textContent).toContain('sergei@personal.example')
    expect(container.textContent).toContain('Alice <alice@example.com>')
    expect(container.textContent).toContain('bob@example.com')
    expect(container.textContent).toContain('Q1 Roadmap Review')
    expect(container.textContent).toContain('Sharing the updated roadmap for review.')
    expect(container.textContent).toContain('Draft')
    expect(findButton(container, 'Send')).toBeTruthy()
    expect(findButton(container, 'Edit')).toBeTruthy()
    expect(findButton(container, 'Open in Mail')).toBeTruthy()
    expect(findButton(container, 'Discard')).toBeTruthy()

    // Injects ref-counted style tag on mount and removes on unmount.
    expect(document.getElementById('piframe-email-draft-block-styles')).toBeTruthy()

    await act(async () => {
      getDraftDeferred.resolve(draft)
      listAccountsDeferred.resolve(DEFAULT_ACCOUNTS)
    })
    await flushAsync()

    expect(harness.rpcCall).toHaveBeenCalledWith('email.getDraft', { id: 'drf_123' })
    expect(harness.rpcCall).toHaveBeenCalledWith('email.listAccounts')

    act(() => {
      unmount?.()
      unmount = null
    })
    expect(harness.unsubscribeSpy).toHaveBeenCalledTimes(1)
    expect(document.getElementById('piframe-email-draft-block-styles')).toBeNull()
  })

  it('hydrates live terminal Sent and Discarded state from email.getDraft with no Send button', async () => {
    const staleDraft = makeDraft({ status: 'draft' })
    const sentDraft = makeDraft({
      status: 'sent',
      sentAt: '2026-12-31T04:15:00.000Z',
      sentMessageId: 'msg_99'
    })

    const sentHarness = createMockHarness({
      draft: staleDraft,
      rpcImpl: async (method) => {
        if (method === 'email.getDraft') return sentDraft
        if (method === 'email.listAccounts') return DEFAULT_ACCOUNTS
        return null
      }
    })

    await mountBlock(sentHarness.ctx)
    await flushAsync()

    expect(container.textContent).toContain('Sent')
    expect(findButton(container, 'Send')).toBeUndefined()
    expect(findButton(container, 'Retry Send')).toBeUndefined()
    expect(findButton(container, 'Edit')).toBeUndefined()
    expect(findButton(container, 'Discard')).toBeUndefined()

    act(() => {
      unmount?.()
      unmount = null
    })

    const discardedDraft = makeDraft({ status: 'discarded' })
    const discardedHarness = createMockHarness({
      draft: staleDraft,
      rpcImpl: async (method) => {
        if (method === 'email.getDraft') return discardedDraft
        if (method === 'email.listAccounts') return DEFAULT_ACCOUNTS
        return null
      }
    })

    await mountBlock(discardedHarness.ctx)
    await flushAsync()

    expect(container.textContent).toContain('Discarded')
    expect(findButton(container, 'Send')).toBeUndefined()
    expect(findButton(container, 'Edit')).toBeUndefined()
    expect(findButton(container, 'Discard')).toBeUndefined()
  })

  it('supports inline Edit mode for To/Cc/Bcc/Subject/Body/From and calls email.updateDraft on Save', async () => {
    const initialDraft = makeDraft()
    let persistedDraft = initialDraft

    const harness = createMockHarness({
      draft: initialDraft,
      rpcImpl: async (method, params) => {
        if (method === 'email.getDraft') return persistedDraft
        if (method === 'email.listAccounts') return DEFAULT_ACCOUNTS
        if (method === 'email.updateDraft') {
          const patch = params as Record<string, unknown>
          persistedDraft = {
            ...persistedDraft,
            accountId: (patch.accountId as string) ?? persistedDraft.accountId,
            to: (patch.to as EmailDraft['to']) ?? persistedDraft.to,
            cc: (patch.cc as EmailDraft['cc']) ?? persistedDraft.cc,
            bcc: (patch.bcc as EmailDraft['bcc']) ?? persistedDraft.bcc,
            subject: (patch.subject as string) ?? persistedDraft.subject,
            body: (patch.body as string) ?? persistedDraft.body,
            updatedAt: '2026-12-31T06:00:00.000Z'
          }
          return persistedDraft
        }
        return null
      }
    })

    await mountBlock(harness.ctx)
    await flushAsync()

    const editBtn = findButton(container, 'Edit')
    expect(editBtn).toBeTruthy()
    act(() => {
      editBtn!.click()
    })

    const fromSelect = container.querySelector('select[aria-label="From"]') as HTMLSelectElement
    const toInput = container.querySelector('input[aria-label="To"]') as HTMLInputElement
    const ccInput = container.querySelector('input[aria-label="Cc"]') as HTMLInputElement
    const bccInput = container.querySelector('input[aria-label="Bcc"]') as HTMLInputElement
    const subjectInput = container.querySelector('input[aria-label="Subject"]') as HTMLInputElement
    const bodyTextarea = container.querySelector('textarea[aria-label="Body"]') as HTMLTextAreaElement

    expect(fromSelect).toBeTruthy()
    expect(toInput).toBeTruthy()
    expect(subjectInput).toBeTruthy()
    expect(bodyTextarea).toBeTruthy()

    // Validation check: empty To shows error banner and skips updateDraft RPC.
    act(() => {
      setNativeValue(toInput, '   ')
    })
    await act(async () => {
      findButton(container, 'Save')!.click()
    })
    await flushAsync()
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/recipient/i)
    expect(harness.rpcCall).not.toHaveBeenCalledWith('email.updateDraft', expect.anything())

    // Populate valid fields and save.
    act(() => {
      setNativeValue(fromSelect, 'acc_work')
      setNativeValue(toInput, 'Carol <carol@example.com>, dave@example.com')
      setNativeValue(ccInput, '')
      setNativeValue(bccInput, 'audit@example.com')
      setNativeValue(subjectInput, 'Updated Q1 Roadmap')
      setNativeValue(bodyTextarea, 'Updated message body.')
    })

    await act(async () => {
      findButton(container, 'Save')!.click()
    })
    await flushAsync()

    expect(harness.rpcCall).toHaveBeenCalledWith('email.updateDraft', {
      id: 'drf_123',
      accountId: 'acc_work',
      to: [
        { name: 'Carol', email: 'carol@example.com' },
        { email: 'dave@example.com' }
      ],
      cc: [],
      bcc: [{ email: 'audit@example.com' }],
      subject: 'Updated Q1 Roadmap',
      body: 'Updated message body.'
    })

    // Exits edit mode and renders updated preview.
    expect(container.querySelector('textarea[aria-label="Body"]')).toBeNull()
    expect(container.textContent).toContain('Updated Q1 Roadmap')
    expect(container.textContent).toContain('Updated message body.')
    expect(container.textContent).toContain('Carol <carol@example.com>, dave@example.com')
    expect(container.textContent).toContain('audit@example.com')
  })

  it('guards against double-send during flight, transitions to Sent, and shows retry Banner on failure', async () => {
    const initialDraft = makeDraft()
    const firstSendDeferred = createDeferred<{ draft: EmailDraft; sentMessage: { id: string } }>()
    let sendCallCount = 0

    const harness = createMockHarness({
      draft: initialDraft,
      rpcImpl: async (method) => {
        if (method === 'email.getDraft') return initialDraft
        if (method === 'email.listAccounts') return DEFAULT_ACCOUNTS
        if (method === 'email.sendDraft') {
          sendCallCount += 1
          if (sendCallCount === 1) {
            return await firstSendDeferred.promise
          }
          return {
            draft: {
              ...initialDraft,
              status: 'sent',
              sentAt: '2026-12-31T06:12:00.000Z',
              sentMessageId: 'msg_sent_2'
            },
            sentMessage: { id: 'msg_sent_2' }
          }
        }
        return null
      }
    })

    await mountBlock(harness.ctx)
    await flushAsync()

    const sendBtn = findButton(container, 'Send')!
    // Rapid double click before first RPC resolves must ONLY fire once.
    act(() => {
      sendBtn.click()
      sendBtn.click()
    })

    expect(sendCallCount).toBe(1)
    expect(harness.rpcCall).toHaveBeenCalledWith('email.sendDraft', { id: 'drf_123' })
    expect(container.textContent).toContain('Sending')
    const inflightBtn = findButton(container, 'Sending…')
    expect(inflightBtn?.disabled).toBe(true)

    // First send fails -> shows error Banner with Retry and allows retry.
    await act(async () => {
      firstSendDeferred.reject(new Error('SMTP connection timed out'))
    })
    await flushAsync()

    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('SMTP connection timed out')
    expect(findButton(container, 'Retry')).toBeTruthy()

    // Retry succeeds -> transitions to Sent with confirmation timestamp and hides Send.
    await act(async () => {
      findButton(container, 'Retry')!.click()
    })
    await flushAsync()

    expect(sendCallCount).toBe(2)
    expect(container.textContent).toContain('Sent')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(findButton(container, 'Send')).toBeUndefined()
    expect(findButton(container, 'Retry Send')).toBeUndefined()
    expect(container.textContent).toMatch(/Sent\s+/)
  })

  it('updates displayed fields and status immediately on live email.draftChanged events', async () => {
    const initialDraft = makeDraft()
    const harness = createMockHarness({ draft: initialDraft })

    await mountBlock(harness.ctx)
    await flushAsync()

    // Unrelated draftId event should be ignored.
    await harness.emitEvent(EVENT_EMAIL_DRAFT_CHANGED, {
      draftId: 'drf_other',
      status: 'sent',
      draft: makeDraft({ id: 'drf_other', subject: 'Wrong Draft', status: 'sent' })
    })
    expect(container.textContent).toContain('Q1 Roadmap Review')
    expect(container.textContent).not.toContain('Wrong Draft')

    // Event from another extension should be ignored.
    await harness.emitEvent(
      EVENT_EMAIL_DRAFT_CHANGED,
      {
        draftId: 'drf_123',
        status: 'draft',
        draft: makeDraft({ subject: 'Spoofed Subject' })
      },
      'other-extension'
    )
    expect(container.textContent).not.toContain('Spoofed Subject')

    // Matching live update (e.g., Pi called email_update_draft).
    await harness.emitEvent(EVENT_EMAIL_DRAFT_CHANGED, {
      draftId: 'drf_123',
      status: 'draft',
      draft: makeDraft({
        subject: 'Revised by Pi',
        body: 'Freshly tightened draft body.',
        status: 'draft',
        updatedAt: '2026-12-31T06:20:00.000Z'
      })
    })

    expect(container.textContent).toContain('Revised by Pi')
    expect(container.textContent).toContain('Freshly tightened draft body.')

    // If user is in Edit mode and the draft becomes sent externally, exits Edit mode.
    act(() => {
      findButton(container, 'Edit')!.click()
    })
    expect(container.querySelector('textarea[aria-label="Body"]')).toBeTruthy()

    await harness.emitEvent(EVENT_EMAIL_DRAFT_CHANGED, {
      draftId: 'drf_123',
      status: 'sent',
      draft: makeDraft({
        subject: 'Revised by Pi',
        body: 'Freshly tightened draft body.',
        status: 'sent',
        sentAt: '2026-12-31T06:21:00.000Z'
      })
    })
    expect(container.querySelector('textarea[aria-label="Body"]')).toBeNull()
    expect(container.textContent).toContain('Sent')
    expect(findButton(container, 'Send')).toBeUndefined()

    // Account list refreshes on generic email.changed events.
    harness.rpcCall.mockClear()
    await harness.emitEvent(EVENT_EMAIL_CHANGED, { reason: 'account_update' })
    await flushAsync()
    expect(harness.rpcCall).toHaveBeenCalledWith('email.listAccounts')
  })

  it('calls email.openInWorkspace on Open in Mail and email.deleteDraft on Discard', async () => {
    const initialDraft = makeDraft()
    const harness = createMockHarness({ draft: initialDraft })

    await mountBlock(harness.ctx)
    await flushAsync()

    await act(async () => {
      findButton(container, 'Open in Mail')!.click()
    })
    await flushAsync()
    expect(harness.rpcCall).toHaveBeenCalledWith('email.openInWorkspace', {
      action: 'open_draft',
      draftId: 'drf_123'
    })

    await act(async () => {
      findButton(container, 'Discard')!.click()
    })
    await flushAsync()
    expect(harness.rpcCall).toHaveBeenCalledWith('email.deleteDraft', { id: 'drf_123' })
    expect(container.textContent).toContain('Discarded')
    expect(findButton(container, 'Send')).toBeUndefined()
    expect(findButton(container, 'Edit')).toBeUndefined()
    expect(findButton(container, 'Discard')).toBeUndefined()
  })

  it('allows switching From account directly in preview mode when multiple accounts exist', async () => {
    const initialDraft = makeDraft({ status: 'failed', lastError: 'Previous send failed' })
    const harness = createMockHarness({ draft: initialDraft })

    await mountBlock(harness.ctx)
    await flushAsync()

    expect(container.textContent).toContain('Failed')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Previous send failed')
    expect(findButton(container, 'Retry Send')).toBeTruthy()

    const previewSelect = container.querySelector('select[aria-label="From account"]') as HTMLSelectElement
    expect(previewSelect).toBeTruthy()
    await act(async () => {
      setNativeValue(previewSelect, 'acc_work')
    })
    await flushAsync()

    expect(harness.rpcCall).toHaveBeenCalledWith('email.updateDraft', {
      id: 'drf_123',
      accountId: 'acc_work'
    })
  })

  it('renders graceful streaming fallback from ctx.args before ctx.details is populated', async () => {
    const harness = createMockHarness({
      draft: null,
      account: null,
      status: 'running',
      args: {
        to: 'alice@example.com',
        subject: 'Streaming Subject',
        body: 'Drafting content…'
      }
    })

    await mountBlock(harness.ctx)
    await flushAsync()

    expect(container.textContent).toContain('alice@example.com')
    expect(container.textContent).toContain('Streaming Subject')
    expect(container.textContent).toContain('Drafting content…')
    expect(harness.rpcCall).not.toHaveBeenCalledWith('email.getDraft', expect.anything())
    expect(findButton(container, 'Send')?.disabled).toBe(true)
  })

  it('ignores stale out-of-order email.getDraft responses after a newer live event', async () => {
    const staleGetDraft = createDeferred<EmailDraft | null>()
    const harness = createMockHarness({
      draft: makeDraft({ status: 'draft', subject: 'Initial Subject' }),
      rpcImpl: async (method) => {
        if (method === 'email.getDraft') return await staleGetDraft.promise
        if (method === 'email.listAccounts') return DEFAULT_ACCOUNTS
        return null
      }
    })

    await mountBlock(harness.ctx, false)

    // Newer live event arrives before initial getDraft resolves.
    await harness.emitEvent(EVENT_EMAIL_DRAFT_CHANGED, {
      draftId: 'drf_123',
      status: 'sent',
      draft: makeDraft({
        status: 'sent',
        subject: 'Final Sent Subject',
        sentAt: '2026-12-31T06:25:00.000Z'
      })
    })
    expect(container.textContent).toContain('Final Sent Subject')
    expect(container.textContent).toContain('Sent')
    expect(findButton(container, 'Send')).toBeUndefined()

    // Stale mount getDraft resolves afterwards with old 'draft' state — must be ignored.
    await act(async () => {
      staleGetDraft.resolve(makeDraft({ status: 'draft', subject: 'Stale Subject' }))
    })
    await flushAsync()

    expect(container.textContent).toContain('Final Sent Subject')
    expect(container.textContent).not.toContain('Stale Subject')
    expect(findButton(container, 'Send')).toBeUndefined()
  })

  it('does not let unrelated email.draftChanged events hijack a streaming draft without an id', async () => {
    const harness = createMockHarness({
      draft: null,
      account: null,
      status: 'running',
      args: {
        to: 'alice@example.com',
        subject: 'Streaming Subject',
        body: 'Drafting content…'
      }
    })

    await mountBlock(harness.ctx)
    await flushAsync()

    // Event with inline draft payload for another draftId must be ignored.
    await harness.emitEvent(EVENT_EMAIL_DRAFT_CHANGED, {
      draftId: 'drf_other',
      status: 'draft',
      draft: makeDraft({
        id: 'drf_other',
        subject: 'Hijacked Subject',
        body: 'Hijacked body',
        status: 'draft'
      })
    })
    // Event without inline draft payload must also NOT trigger a fetch or adopt drf_other.
    await harness.emitEvent(EVENT_EMAIL_DRAFT_CHANGED, {
      draftId: 'drf_other',
      status: 'draft'
    })
    await flushAsync()

    expect(container.textContent).toContain('Streaming Subject')
    expect(container.textContent).toContain('Drafting content…')
    expect(container.textContent).not.toContain('Hijacked Subject')
    expect(container.textContent).not.toContain('Hijacked body')
    expect(harness.rpcCall).not.toHaveBeenCalledWith('email.getDraft', expect.anything())
    expect(findButton(container, 'Send')?.disabled).toBe(true)
  })

  it('dismisses a failed send Banner in a single click when both actionError and draft.lastError are set', async () => {
    const initialDraft = makeDraft()
    let emitOnFail!: () => Promise<void>
    const harness = createMockHarness({
      draft: initialDraft,
      rpcImpl: async (method) => {
        if (method === 'email.getDraft') return initialDraft
        if (method === 'email.listAccounts') return DEFAULT_ACCOUNTS
        if (method === 'email.sendDraft') {
          await emitOnFail()
          throw new Error('SMTP connection refused')
        }
        return null
      }
    })
    emitOnFail = async () => {
      await harness.emitEvent(EVENT_EMAIL_DRAFT_CHANGED, {
        draftId: 'drf_123',
        status: 'failed',
        draft: makeDraft({
          status: 'failed',
          lastError: 'SMTP connection refused'
        })
      })
    }

    await mountBlock(harness.ctx)
    await flushAsync()

    await act(async () => {
      findButton(container, 'Send')!.click()
    })
    await flushAsync()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('SMTP connection refused')

    const dismissBtn = container.querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement
    expect(dismissBtn).toBeTruthy()
    act(() => {
      dismissBtn.click()
    })

    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('ignores stale mount email.getDraft after a payload-less email.draftChanged refetch', async () => {
    const staleMountFetch = createDeferred<EmailDraft | null>()
    const eventFetch = createDeferred<EmailDraft | null>()
    let getDraftCalls = 0
    const harness = createMockHarness({
      draft: makeDraft({ status: 'draft', subject: 'Initial Subject' }),
      rpcImpl: async (method) => {
        if (method === 'email.getDraft') {
          getDraftCalls += 1
          return getDraftCalls === 1 ? await staleMountFetch.promise : await eventFetch.promise
        }
        if (method === 'email.listAccounts') return DEFAULT_ACCOUNTS
        return null
      }
    })

    await mountBlock(harness.ctx, false)
    expect(getDraftCalls).toBe(1)

    // Event arrives without inline payload.draft -> triggers a newer refetch.
    await harness.emitEvent(EVENT_EMAIL_DRAFT_CHANGED, { draftId: 'drf_123' })
    expect(getDraftCalls).toBe(2)

    await act(async () => {
      eventFetch.resolve(
        makeDraft({
          status: 'sent',
          subject: 'Event Refetched Subject',
          sentAt: '2026-12-31T06:28:00.000Z'
        })
      )
    })
    await flushAsync()
    expect(container.textContent).toContain('Event Refetched Subject')
    expect(container.textContent).toContain('Sent')

    // Slower mount fetch resolves afterwards with stale draft -> must be ignored.
    await act(async () => {
      staleMountFetch.resolve(makeDraft({ status: 'draft', subject: 'Stale Mount Subject' }))
    })
    await flushAsync()

    expect(container.textContent).toContain('Event Refetched Subject')
    expect(container.textContent).not.toContain('Stale Mount Subject')
    expect(findButton(container, 'Send')).toBeUndefined()
  })

  it('shows an error banner when Open in Mail returns { ok: false, error }', async () => {
    const harness = createMockHarness({
      draft: makeDraft(),
      rpcImpl: async (method) => {
        if (method === 'email.getDraft') return makeDraft()
        if (method === 'email.listAccounts') return DEFAULT_ACCOUNTS
        if (method === 'email.openInWorkspace') {
          return { ok: false, error: 'Workspace unavailable' }
        }
        return null
      }
    })

    await mountBlock(harness.ctx)
    await flushAsync()

    await act(async () => {
      findButton(container, 'Open in Mail')!.click()
    })
    await flushAsync()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Workspace unavailable')
  })

  it('keeps chat-block styles token-only with Bond/Panda button border rules', () => {
    const cssPath = path.resolve(import.meta.dirname, '../src/chat-block/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\brgba?\s*\(/)
    expect(css).toContain('border: 1px solid var(--border)')
    expect(css).toContain('background-clip: padding-box')
    expect(css).toContain('color-mix(')
    expect(css).toContain(':where(')
    expect(css).toContain('opacity: 1')
  })
})
