import { describe, expect, it, vi } from 'vitest'
import {
  buildEmailSchemaMappedArgs,
  detectEmailMcpPreset,
  resolveEmailPresetTools,
  supportsComposioAccountRouting
} from '../src/main/sync/presets'
import { createMcpEmailSyncAdapter } from '../src/main/sync/mcp-adapter'
import { EmailSyncAuthRequiredError } from '../src/main/sync/types'
import type {
  ExtensionBackendMcpApi,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor
} from '../src/shared/types'

function jsonResult(data: unknown, isError = false): ExtensionMcpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    isError
  }
}

function encodeBase64Url(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

function createMockMcp(
  tools: ExtensionMcpToolDescriptor[],
  handler: (
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>
  ) => Promise<ExtensionMcpToolCallResult> | ExtensionMcpToolCallResult
): {
  mcp: ExtensionBackendMcpApi
  listTools: ReturnType<typeof vi.fn>
  callTool: ReturnType<typeof vi.fn>
} {
  const listTools = vi.fn(async () => tools)
  const callTool = vi.fn(
    async (serverName: string, toolName: string, args?: Record<string, unknown>) =>
      handler(serverName, toolName, args)
  )
  return {
    mcp: {
      listServers: () => [],
      listTools,
      callTool
    },
    listTools,
    callTool
  }
}

const GMAIL_TOOLS: ExtensionMcpToolDescriptor[] = [
  {
    name: 'GMAIL_GET_PROFILE',
    inputSchema: {
      type: 'object',
      properties: { user_id: { type: 'string' } }
    }
  },
  {
    name: 'GMAIL_FETCH_EMAILS',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: 'string' },
        query: { type: 'string' },
        max_results: { type: 'number' },
        page_token: { type: 'string' },
        include_spam_trash: { type: 'boolean' }
      }
    }
  },
  {
    name: 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: 'string' },
        message_id: { type: 'string' },
        format: { type: 'string' }
      }
    }
  },
  {
    name: 'GMAIL_SEND_EMAIL',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: 'string' },
        recipient_email: { type: 'string' },
        extra_recipients: { type: 'array', items: { type: 'string' } },
        cc: { type: 'array', items: { type: 'string' } },
        bcc: { type: 'array', items: { type: 'string' } },
        subject: { type: 'string' },
        body: { type: 'string' },
        is_html: { type: 'boolean' }
      }
    }
  },
  {
    name: 'GMAIL_REPLY_TO_THREAD',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: 'string' },
        thread_id: { type: 'string' },
        recipient_email: { type: 'string' },
        cc: { type: 'array', items: { type: 'string' } },
        message_body: { type: 'string' },
        is_html: { type: 'boolean' }
      }
    }
  },
  {
    name: 'GMAIL_ADD_LABEL_TO_EMAIL',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: 'string' },
        message_id: { type: 'string' },
        add_label_ids: { type: 'array', items: { type: 'string' } },
        remove_label_ids: { type: 'array', items: { type: 'string' } }
      }
    }
  },
  {
    name: 'GMAIL_MOVE_TO_TRASH',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: 'string' },
        message_id: { type: 'string' }
      }
    }
  },
  {
    name: 'GMAIL_DELETE_MESSAGE',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: 'string' },
        message_id: { type: 'string' }
      }
    }
  }
]

const OUTLOOK_TOOLS: ExtensionMcpToolDescriptor[] = [
  {
    name: 'OUTLOOK_GET_PROFILE',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'OUTLOOK_LIST_MESSAGES',
    inputSchema: {
      type: 'object',
      properties: {
        top: { type: 'number' },
        skip: { type: 'number' },
        filter: { type: 'string' }
      }
    }
  },
  {
    name: 'OUTLOOK_SEARCH_MESSAGES',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        top: { type: 'number' }
      }
    }
  },
  {
    name: 'OUTLOOK_GET_MESSAGE',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string' }
      }
    }
  },
  {
    name: 'OUTLOOK_SEND_EMAIL',
    inputSchema: {
      type: 'object',
      properties: {
        toRecipients: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              emailAddress: {
                type: 'object',
                properties: { address: { type: 'string' }, name: { type: 'string' } }
              }
            }
          }
        },
        ccRecipients: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              emailAddress: {
                type: 'object',
                properties: { address: { type: 'string' }, name: { type: 'string' } }
              }
            }
          }
        },
        subject: { type: 'string' },
        body: {
          type: 'object',
          properties: {
            contentType: { type: 'string' },
            content: { type: 'string' }
          }
        }
      }
    }
  },
  {
    name: 'OUTLOOK_REPLY_EMAIL',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string' },
        comment: { type: 'string' }
      }
    }
  },
  {
    name: 'OUTLOOK_UPDATE_MESSAGE',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string' },
        isRead: { type: 'boolean' },
        flag: {
          type: 'object',
          properties: { flagStatus: { type: 'string' } }
        }
      }
    }
  },
  {
    name: 'OUTLOOK_MOVE_MESSAGE',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string' },
        destination_id: { type: 'string' }
      }
    }
  },
  {
    name: 'OUTLOOK_DELETE_MESSAGE',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string' }
      }
    }
  }
]

function makeToolRouterTools(options?: {
  itemAccountKey?: 'connected_account_id' | 'account'
  topLevelAccountKey?: 'connected_account_id' | 'account'
}): ExtensionMcpToolDescriptor[] {
  const itemProps: Record<string, unknown> = {
    tool_slug: { type: 'string' },
    arguments: { type: 'object' }
  }
  if (options?.itemAccountKey) {
    itemProps[options.itemAccountKey] = { type: 'string' }
  }
  const topProps: Record<string, unknown> = {
    tools: {
      type: 'array',
      items: {
        type: 'object',
        properties: itemProps
      }
    },
    session_id: { type: 'string' }
  }
  if (options?.topLevelAccountKey) {
    topProps[options.topLevelAccountKey] = { type: 'string' }
  }
  return [
    {
      name: 'COMPOSIO_SEARCH_TOOLS',
      inputSchema: {
        type: 'object',
        properties: {
          queries: { type: 'array', items: { type: 'object' } }
        }
      }
    },
    {
      name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
      inputSchema: {
        type: 'object',
        properties: topProps
      }
    }
  ]
}

describe('presets', () => {
  it('detects direct Gmail over Tool Router, direct Outlook, Tool Router, and null', () => {
    expect(
      detectEmailMcpPreset([...GMAIL_TOOLS, ...makeToolRouterTools()])
    ).toBe('composio-gmail')
    expect(detectEmailMcpPreset(OUTLOOK_TOOLS)).toBe('composio-outlook')
    expect(detectEmailMcpPreset(makeToolRouterTools())).toBe('composio-tool-router')
    expect(detectEmailMcpPreset([{ name: 'SOME_OTHER_TOOL', inputSchema: {} }])).toBeNull()
  })

  it('never selects hard-delete slugs for Gmail, Outlook, or generic Composio toolkits', () => {
    const gmailResolved = resolveEmailPresetTools('composio-gmail', GMAIL_TOOLS)
    expect(gmailResolved.trashMessage).toBe('GMAIL_MOVE_TO_TRASH')
    expect(gmailResolved.trashMessage).not.toBe('GMAIL_DELETE_MESSAGE')

    const gmailOnlyDelete = resolveEmailPresetTools(
      'composio-gmail',
      GMAIL_TOOLS.filter((t) => t.name !== 'GMAIL_MOVE_TO_TRASH')
    )
    expect(gmailOnlyDelete.trashMessage).toBeNull()

    const outlookResolved = resolveEmailPresetTools('composio-outlook', OUTLOOK_TOOLS)
    expect(outlookResolved.trashMessage).toBe('OUTLOOK_MOVE_MESSAGE')
    expect(outlookResolved.trashMessage).not.toBe('OUTLOOK_DELETE_MESSAGE')

    const outlookOnlyDelete = resolveEmailPresetTools(
      'composio-outlook',
      OUTLOOK_TOOLS.filter((t) => t.name !== 'OUTLOOK_MOVE_MESSAGE')
    )
    expect(outlookOnlyDelete.trashMessage).toBeNull()

    const genericHardDeleteOnly = new Map<string, ExtensionMcpToolDescriptor>([
      ['ZOHOMAIL_LIST_EMAILS', { name: 'ZOHOMAIL_LIST_EMAILS', inputSchema: {} }],
      ['ZOHOMAIL_DELETE_EMAIL', { name: 'ZOHOMAIL_DELETE_EMAIL', inputSchema: {} }],
      ['ZOHOMAIL_DELETE_MESSAGE', { name: 'ZOHOMAIL_DELETE_MESSAGE', inputSchema: {} }],
      [
        'ZOHOMAIL_PERMANENTLY_DELETE_EMAIL',
        { name: 'ZOHOMAIL_PERMANENTLY_DELETE_EMAIL', inputSchema: {} }
      ]
    ])
    const zohoResolved = resolveEmailPresetTools(
      'composio-tool-router',
      makeToolRouterTools(),
      { toolkit: 'zohomail', innerTools: genericHardDeleteOnly }
    )
    expect(zohoResolved.trashMessage).toBeNull()
  })

  it('inspects Composio account routing support on item and top-level schemas', () => {
    expect(
      supportsComposioAccountRouting(
        makeToolRouterTools({ itemAccountKey: 'connected_account_id' })[1].inputSchema
      )
    ).toEqual({ supported: true, itemKey: 'connected_account_id' })

    expect(
      supportsComposioAccountRouting(
        makeToolRouterTools({ topLevelAccountKey: 'account' })[1].inputSchema
      )
    ).toEqual({ supported: true, topLevelKey: 'account' })

    expect(supportsComposioAccountRouting(makeToolRouterTools()[1].inputSchema)).toEqual({
      supported: false
    })
  })

  it('maps Graph recipient objects and Text body object schemas in buildEmailSchemaMappedArgs', () => {
    const args = buildEmailSchemaMappedArgs(
      'sendEmail',
      OUTLOOK_TOOLS.find((t) => t.name === 'OUTLOOK_SEND_EMAIL')!.inputSchema,
      {
        to: [{ email: 'alice@example.com', name: 'Alice' }],
        cc: [{ email: 'bob@example.com' }],
        subject: 'Hello',
        body: 'Plain text body'
      }
    )
    expect(args).toEqual({
      toRecipients: [{ emailAddress: { address: 'alice@example.com', name: 'Alice' } }],
      ccRecipients: [{ emailAddress: { address: 'bob@example.com' } }],
      subject: 'Hello',
      body: { contentType: 'Text', content: 'Plain text body' }
    })
  })

  it('enforces strict text/plain for outgoing emails and returns metaExecuteTool: null when absent', () => {
    const gmailArgs = buildEmailSchemaMappedArgs(
      'sendEmail',
      {
        type: 'object',
        properties: {
          user_id: { type: 'string' },
          recipient_email: { type: 'string' },
          subject: { type: 'string' },
          html_body: { type: 'string' },
          is_html: { type: 'boolean' }
        }
      },
      {
        to: [{ email: 'alice@example.com' }],
        subject: 'Plain only',
        body: 'Hello plain'
      }
    )
    expect(gmailArgs.is_html).toBe(false)
    expect('html_body' in gmailArgs).toBe(false)

    const graphArgs = buildEmailSchemaMappedArgs(
      'sendEmail',
      OUTLOOK_TOOLS.find((t) => t.name === 'OUTLOOK_SEND_EMAIL')!.inputSchema,
      {
        to: [{ email: 'alice@example.com' }],
        subject: 'Plain only',
        body: 'Hello plain'
      }
    )
    expect(graphArgs.body).toEqual({ contentType: 'Text', content: 'Hello plain' })

    const missingMeta = resolveEmailPresetTools('composio-tool-router', [
      { name: 'COMPOSIO_SEARCH_TOOLS', inputSchema: {} }
    ])
    expect(missingMeta.metaExecuteTool).toBeNull()
  })
})

describe('Gmail direct (composio-gmail)', () => {
  it('auto-detects GMAIL_*, probes profile, hydrates stub messages via two-step fetch, normalizes base64url MIME & labels, skips DRAFT/SPAM', async () => {
    const htmlPart = encodeBase64Url('<p>Hello <b>World</b></p>')
    const textPart = encodeBase64Url('Hello World')

    const { mcp, callTool } = createMockMcp(GMAIL_TOOLS, (_server, toolName, args) => {
      if (toolName === 'GMAIL_GET_PROFILE') {
        return jsonResult({
          successful: true,
          data: { emailAddress: 'me@gmail.com', historyId: '9001' }
        })
      }
      if (toolName === 'GMAIL_FETCH_EMAILS') {
        return jsonResult({
          successful: true,
          data: {
            messages: [
              {
                id: 'gm_1',
                threadId: 'th_1',
                labelIds: ['INBOX', 'UNREAD', 'STARRED'],
                snippet: 'Stub snippet 1'
              },
              {
                id: 'gm_draft',
                threadId: 'th_d',
                labelIds: ['DRAFT'],
                snippet: 'Should be skipped'
              },
              {
                id: 'gm_spam',
                threadId: 'th_s',
                labelIds: ['SPAM'],
                snippet: 'Should be skipped'
              },
              {
                id: 'gm_sent',
                threadId: 'th_2',
                labelIds: ['SENT'],
                snippet: 'Sent message stub'
              }
            ]
          }
        })
      }
      if (toolName === 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID') {
        if (args?.message_id === 'gm_1') {
          return jsonResult({
            successful: true,
            data: {
              id: 'gm_1',
              threadId: 'th_1',
              labelIds: ['INBOX', 'UNREAD', 'STARRED'],
              snippet: 'Hydrated snippet 1',
              internalDate: '1735689600000',
              payload: {
                mimeType: 'multipart/mixed',
                headers: [
                  { name: 'From', value: 'Alice Example <alice@example.com>' },
                  { name: 'To', value: 'me@gmail.com' },
                  { name: 'Cc', value: 'Bob <bob@example.com>' },
                  { name: 'Subject', value: 'Quarterly Update' },
                  { name: 'Message-ID', value: '<msg-1@example.com>' },
                  { name: 'In-Reply-To', value: '<msg-0@example.com>' },
                  { name: 'References', value: '<msg-00@example.com> <msg-0@example.com>' }
                ],
                parts: [
                  {
                    mimeType: 'multipart/alternative',
                    parts: [
                      { mimeType: 'text/plain', body: { data: textPart } },
                      { mimeType: 'text/html', body: { data: htmlPart } }
                    ]
                  },
                  {
                    filename: 'report.pdf',
                    mimeType: 'application/pdf',
                    body: { attachmentId: 'att_1', size: 2048 }
                  }
                ]
              }
            }
          })
        }
        return jsonResult({
          successful: true,
          data: {
            id: 'gm_sent',
            threadId: 'th_2',
            labelIds: ['SENT'],
            snippet: 'Sent message',
            internalDate: '1735693200000',
            payload: {
              mimeType: 'text/plain',
              headers: [
                { name: 'From', value: 'me@gmail.com' },
                { name: 'To', value: 'carol@example.com' },
                { name: 'Subject', value: 'Re: Status' }
              ],
              body: { data: encodeBase64Url('All good!') }
            }
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'gmail-mcp',
      preset: 'auto'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.detectedPreset).toBe('composio-gmail')
    expect(probe.profileEmail).toBe('me@gmail.com')
    expect(probe.matchedTools.trashMessage).toBe('GMAIL_MOVE_TO_TRASH')
    expect(Object.values(probe.matchedTools)).not.toContain('GMAIL_DELETE_MESSAGE')

    // Stub-only pull omits body fields & threading headers so EmailStore.hasMessageBody() remains false
    const stubPull = await adapter.pullMessages({ hydrateBodies: false })
    expect(stubPull.messages).toHaveLength(2)
    expect(stubPull.messages[0].remoteId).toBe('gm_1')
    expect('textBody' in stubPull.messages[0]).toBe(false)
    expect('htmlBody' in stubPull.messages[0]).toBe(false)
    expect('messageIdHeader' in stubPull.messages[0]).toBe(false)
    expect('inReplyTo' in stubPull.messages[0]).toBe(false)
    expect('references' in stubPull.messages[0]).toBe(false)

    // Full pull performs two-step hydration
    const hydrated = await adapter.pullMessages()
    expect(hydrated.messages).toHaveLength(2)
    const msg1 = hydrated.messages[0]
    expect(msg1.folder).toBe('inbox')
    expect(msg1.isRead).toBe(false)
    expect(msg1.isStarred).toBe(true)
    expect(msg1.from).toEqual({ name: 'Alice Example', email: 'alice@example.com' })
    expect(msg1.to).toEqual([{ email: 'me@gmail.com' }])
    expect(msg1.cc).toEqual([{ name: 'Bob', email: 'bob@example.com' }])
    expect(msg1.subject).toBe('Quarterly Update')
    expect(msg1.textBody).toBe('Hello World')
    expect(msg1.htmlBody).toBe('<p>Hello <b>World</b></p>')
    expect(msg1.messageIdHeader).toBe('<msg-1@example.com>')
    expect(msg1.inReplyTo).toBe('<msg-0@example.com>')
    expect(msg1.references).toEqual(['<msg-00@example.com>', '<msg-0@example.com>'])
    expect(msg1.hasAttachments).toBe(true)
    expect(msg1.attachments).toEqual([
      { id: 'att_1', filename: 'report.pdf', mimeType: 'application/pdf', size: 2048 }
    ])

    const msgSent = hydrated.messages[1]
    expect(msgSent.folder).toBe('sent')
    expect(msgSent.isRead).toBe(true)
    expect(msgSent.isStarred).toBe(false)
    expect(msgSent.textBody).toBe('All good!')

    expect(
      callTool.mock.calls.filter(([, name]) => name === 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID')
    ).toHaveLength(2)
  })

  it('sends via GMAIL_SEND_EMAIL, replies via GMAIL_REPLY_TO_THREAD, modifies labels, and soft-trashes via GMAIL_MOVE_TO_TRASH', async () => {
    const { mcp, callTool } = createMockMcp(GMAIL_TOOLS, (_server, toolName) => {
      if (toolName === 'GMAIL_SEND_EMAIL') {
        return jsonResult({ successful: true, data: { id: 'sent_1', threadId: 'thr_1' } })
      }
      if (toolName === 'GMAIL_REPLY_TO_THREAD') {
        return jsonResult({ successful: true, data: { id: 'reply_1', threadId: 'thr_1' } })
      }
      if (toolName === 'GMAIL_ADD_LABEL_TO_EMAIL') {
        return jsonResult({ successful: true, data: { id: 'gm_1' } })
      }
      if (toolName === 'GMAIL_MOVE_TO_TRASH') {
        return jsonResult({ successful: true, data: { id: 'gm_1' } })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'gmail-mcp',
      preset: 'auto'
    })

    const sent = await adapter.sendEmail({
      to: [{ email: 'alice@example.com' }, { email: 'bob@example.com' }],
      cc: [{ email: 'cc@example.com' }],
      subject: 'Hello',
      body: 'Plain body'
    })
    expect(sent).toEqual({ remoteId: 'sent_1', remoteThreadId: 'thr_1' })
    expect(callTool).toHaveBeenCalledWith(
      'gmail-mcp',
      'GMAIL_SEND_EMAIL',
      expect.objectContaining({
        user_id: 'me',
        recipient_email: 'alice@example.com',
        extra_recipients: ['bob@example.com'],
        cc: ['cc@example.com'],
        subject: 'Hello',
        body: 'Plain body',
        is_html: false
      }),
      undefined
    )

    const replied = await adapter.sendEmail({
      to: [{ email: 'alice@example.com' }],
      subject: 'Re: Hello',
      body: 'Reply body',
      remoteThreadId: 'thr_1'
    })
    expect(replied).toEqual({ remoteId: 'reply_1', remoteThreadId: 'thr_1' })
    expect(callTool).toHaveBeenCalledWith(
      'gmail-mcp',
      'GMAIL_REPLY_TO_THREAD',
      expect.objectContaining({
        user_id: 'me',
        thread_id: 'thr_1',
        recipient_email: 'alice@example.com',
        message_body: 'Reply body'
      }),
      undefined
    )

    await adapter.modifyMessage('gm_1', { isRead: true, isStarred: true, folder: 'archive' })
    expect(callTool).toHaveBeenCalledWith(
      'gmail-mcp',
      'GMAIL_ADD_LABEL_TO_EMAIL',
      expect.objectContaining({
        user_id: 'me',
        message_id: 'gm_1',
        add_label_ids: ['STARRED'],
        remove_label_ids: ['UNREAD', 'INBOX']
      }),
      undefined
    )

    await adapter.trashMessage('gm_1')
    expect(callTool).toHaveBeenCalledWith(
      'gmail-mcp',
      'GMAIL_MOVE_TO_TRASH',
      expect.objectContaining({ user_id: 'me', message_id: 'gm_1' }),
      undefined
    )
    expect(callTool.mock.calls.some(([, name]) => name === 'GMAIL_DELETE_MESSAGE')).toBe(false)
  })
})

describe('Outlook direct (composio-outlook)', () => {
  it('auto-detects OUTLOOK_*, normalizes Graph messages, builds Graph send payloads, searches, and soft-trashes via deleteditems', async () => {
    const { mcp, callTool } = createMockMcp(OUTLOOK_TOOLS, (_server, toolName) => {
      if (toolName === 'OUTLOOK_GET_PROFILE') {
        return jsonResult({
          displayName: 'Pat Dev',
          mail: 'pat@contoso.com'
        })
      }
      if (toolName === 'OUTLOOK_LIST_MESSAGES') {
        return jsonResult({
          value: [
            {
              id: 'ol_1',
              conversationId: 'conv_1',
              parentFolderName: 'Inbox',
              from: { emailAddress: { name: 'Dana', address: 'dana@contoso.com' } },
              toRecipients: [{ emailAddress: { name: 'Pat', address: 'pat@contoso.com' } }],
              subject: 'Roadmap Review',
              bodyPreview: 'Let us meet tomorrow',
              body: { contentType: 'HTML', content: '<p>Let us meet tomorrow</p>' },
              receivedDateTime: '2026-12-30T10:00:00Z',
              isRead: false,
              flag: { flagStatus: 'flagged' },
              hasAttachments: false,
              internetMessageId: '<ol-1@contoso.com>'
            }
          ]
        })
      }
      if (toolName === 'OUTLOOK_SEARCH_MESSAGES') {
        return jsonResult({
          value: [
            {
              id: 'ol_2',
              conversationId: 'conv_2',
              from: { emailAddress: { address: 'erin@contoso.com' } },
              toRecipients: [{ emailAddress: { address: 'pat@contoso.com' } }],
              subject: 'Budget',
              bodyPreview: 'Q4 budget attached',
              body: { contentType: 'Text', content: 'Q4 budget attached' },
              receivedDateTime: '2026-12-29T09:00:00Z',
              isRead: true
            }
          ]
        })
      }
      if (toolName === 'OUTLOOK_SEND_EMAIL') {
        return jsonResult({ id: 'ol_sent_1', conversationId: 'conv_9' })
      }
      if (toolName === 'OUTLOOK_MOVE_MESSAGE') {
        return jsonResult({ id: 'ol_1', parentFolderId: 'deleteditems' })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'outlook-mcp',
      preset: 'auto'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.detectedPreset).toBe('composio-outlook')
    expect(probe.profileEmail).toBe('pat@contoso.com')
    expect(probe.profileName).toBe('Pat Dev')
    expect(probe.matchedTools.trashMessage).toBe('OUTLOOK_MOVE_MESSAGE')
    expect(Object.values(probe.matchedTools)).not.toContain('OUTLOOK_DELETE_MESSAGE')

    const pulled = await adapter.pullMessages()
    expect(pulled.messages).toHaveLength(1)
    expect(pulled.messages[0]).toMatchObject({
      remoteId: 'ol_1',
      remoteThreadId: 'conv_1',
      folder: 'inbox',
      from: { name: 'Dana', email: 'dana@contoso.com' },
      to: [{ name: 'Pat', email: 'pat@contoso.com' }],
      subject: 'Roadmap Review',
      isRead: false,
      isStarred: true,
      textBody: 'Let us meet tomorrow',
      htmlBody: '<p>Let us meet tomorrow</p>',
      messageIdHeader: '<ol-1@contoso.com>'
    })

    const found = await adapter.searchMessages('budget', 5)
    expect(found).toHaveLength(1)
    expect(found[0].remoteId).toBe('ol_2')
    expect(callTool).toHaveBeenCalledWith(
      'outlook-mcp',
      'OUTLOOK_SEARCH_MESSAGES',
      { query: 'budget', top: 5 },
      undefined
    )

    await adapter.sendEmail({
      to: [{ email: 'dana@contoso.com', name: 'Dana' }],
      subject: 'Follow-up',
      body: 'Thanks Dana',
      remoteThreadId: 'conv_1'
    })
    expect(callTool).toHaveBeenCalledWith(
      'outlook-mcp',
      'OUTLOOK_SEND_EMAIL',
      {
        toRecipients: [{ emailAddress: { address: 'dana@contoso.com', name: 'Dana' } }],
        subject: 'Follow-up',
        body: { contentType: 'Text', content: 'Thanks Dana' }
      },
      undefined
    )

    await adapter.trashMessage('ol_1')
    expect(callTool).toHaveBeenCalledWith(
      'outlook-mcp',
      'OUTLOOK_MOVE_MESSAGE',
      { message_id: 'ol_1', destination_id: 'deleteditems' },
      undefined
    )
    expect(callTool.mock.calls.some(([, name]) => name === 'OUTLOOK_DELETE_MESSAGE')).toBe(false)
  })
})

describe('Composio Tool Router (composio-tool-router)', () => {
  function makeSearchResponse(sessionId = 'sess_1') {
    return jsonResult({
      successful: true,
      data: {
        session_id: sessionId,
        toolkit_connection_statuses: [
          { toolkit: 'gmail', has_active_connection: true, status: 'active' },
          { toolkit: 'outlook', has_active_connection: true, status: 'active' },
          { toolkit: 'zohomail', has_active_connection: true, status: 'active' },
          { toolkit: 'slack', has_active_connection: true, status: 'active' }
        ],
        tool_schemas: {
          GMAIL_GET_PROFILE: {
            input_schema: { type: 'object', properties: { user_id: { type: 'string' } } }
          },
          GMAIL_FETCH_EMAILS: {
            input_schema: {
              type: 'object',
              properties: { user_id: { type: 'string' }, max_results: { type: 'number' } }
            }
          },
          OUTLOOK_LIST_MESSAGES: {
            input_schema: { type: 'object', properties: { top: { type: 'number' } } }
          },
          ZOHOMAIL_LIST_EMAILS: {
            input_schema: {
              type: 'object',
              properties: { limit: { type: 'number' }, cursor: { type: 'string' } }
            }
          },
          ZOHOMAIL_SEND_EMAIL: {
            input_schema: {
              type: 'object',
              properties: {
                to: { type: 'string' },
                subject: { type: 'string' },
                content: { type: 'string' }
              }
            }
          },
          ZOHOMAIL_MOVE_TO_TRASH: {
            input_schema: {
              type: 'object',
              properties: { message_id: { type: 'string' } }
            }
          },
          ZOHOMAIL_DELETE_EMAIL: {
            input_schema: {
              type: 'object',
              properties: { message_id: { type: 'string' } }
            }
          }
        }
      }
    })
  }

  it('discovers multiple connected email toolkits (gmail + outlook + zohomail) and resolves generic third-party zohomail slugs without hardcoding Zoho', async () => {
    const { mcp, callTool } = createMockMcp(makeToolRouterTools(), (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') return makeSearchResponse('sess_zoho')
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const items = args?.tools as Array<{ tool_slug: string; arguments: Record<string, unknown> }>
        const slug = items[0].tool_slug
        if (slug === 'ZOHOMAIL_LIST_EMAILS') {
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  response: {
                    successful: true,
                    data: {
                      emails: [
                        {
                          messageId: 'zm_1',
                          threadId: 'zth_1',
                          fromAddress: 'sender@zohomail.com',
                          to: 'me@zohomail.com',
                          subject: 'Zoho Test',
                          summary: 'Zoho snippet',
                          content: 'Full Zoho body',
                          receivedTime: 1735689600000,
                          isRead: false
                        }
                      ]
                    }
                  }
                }
              ]
            }
          })
        }
        if (slug === 'ZOHOMAIL_SEND_EMAIL') {
          return jsonResult({
            successful: true,
            data: { results: [{ response: { successful: true, data: { id: 'zm_sent_1' } } }] }
          })
        }
        if (slug === 'ZOHOMAIL_MOVE_TO_TRASH') {
          return jsonResult({
            successful: true,
            data: { results: [{ response: { successful: true, data: { ok: true } } }] }
          })
        }
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio-router',
      preset: 'auto',
      toolkit: 'zohomail'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.detectedPreset).toBe('composio-tool-router')
    expect(probe.toolkit).toBe('zohomail')
    expect(probe.discoveredToolkits?.map((t) => t.toolkit)).toEqual([
      'gmail',
      'outlook',
      'zohomail'
    ])
    expect(probe.matchedTools.listMessages).toBe('ZOHOMAIL_LIST_EMAILS')
    expect(probe.matchedTools.sendEmail).toBe('ZOHOMAIL_SEND_EMAIL')
    expect(probe.matchedTools.trashMessage).toBe('ZOHOMAIL_MOVE_TO_TRASH')
    expect(Object.values(probe.matchedTools)).not.toContain('ZOHOMAIL_DELETE_EMAIL')

    const pulled = await adapter.pullMessages()
    expect(pulled.messages).toHaveLength(1)
    expect(pulled.messages[0]).toMatchObject({
      remoteId: 'zm_1',
      subject: 'Zoho Test',
      textBody: 'Full Zoho body',
      from: { email: 'sender@zohomail.com' }
    })

    await adapter.sendEmail({
      to: [{ email: 'dest@example.com' }],
      subject: 'Hi from Zoho',
      body: 'Body text'
    })
    expect(callTool).toHaveBeenCalledWith(
      'composio-router',
      'COMPOSIO_MULTI_EXECUTE_TOOL',
      expect.objectContaining({
        session_id: 'sess_zoho',
        tools: [
          {
            tool_slug: 'ZOHOMAIL_SEND_EMAIL',
            arguments: {
              to: 'dest@example.com',
              subject: 'Hi from Zoho',
              content: 'Body text'
            }
          }
        ]
      }),
      undefined
    )

    await adapter.trashMessage('zm_1')
    expect(callTool).toHaveBeenCalledWith(
      'composio-router',
      'COMPOSIO_MULTI_EXECUTE_TOOL',
      expect.objectContaining({
        tools: [
          {
            tool_slug: 'ZOHOMAIL_MOVE_TO_TRASH',
            arguments: { message_id: 'zm_1' }
          }
        ]
      }),
      undefined
    )
  })

  it('renews expired session_id once transparently and retries', async () => {
    let searchCount = 0
    let execCount = 0
    const { mcp, callTool } = createMockMcp(makeToolRouterTools(), (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        searchCount++
        return makeSearchResponse(`sess_${searchCount}`)
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        execCount++
        if (execCount === 1) {
          return jsonResult({ successful: false, error: 'session expired: invalid session_id' })
        }
        expect(args?.session_id).toBe('sess_2')
        return jsonResult({
          successful: true,
          data: { results: [{ response: { successful: true, data: { messages: [] } } }] }
        })
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })

    const res = await adapter.pullMessages()
    expect(res.messages).toEqual([])
    expect(searchCount).toBe(2)
    expect(execCount).toBe(2)
    expect(callTool.mock.calls.filter(([, n]) => n === 'COMPOSIO_MULTI_EXECUTE_TOOL')).toHaveLength(2)
  })

  it('routes connectedAccountId via Composio item key and NEVER injects it into Gmail user_id', async () => {
    const { mcp, callTool } = createMockMcp(
      makeToolRouterTools({ itemAccountKey: 'connected_account_id' }),
      (_server, toolName) => {
        if (toolName === 'COMPOSIO_SEARCH_TOOLS') return makeSearchResponse('sess_acct')
        if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
          return jsonResult({
            successful: true,
            data: { results: [{ response: { successful: true, data: { messages: [] } } }] }
          })
        }
        throw new Error(`Unexpected call: ${toolName}`)
      }
    )

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router',
      toolkit: 'gmail',
      connectedAccountId: 'ca_work_1'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.supportsConnectedAccountRouting).toBe(true)

    await adapter.pullMessages()
    const execCalls = callTool.mock.calls.filter(([, n]) => n === 'COMPOSIO_MULTI_EXECUTE_TOOL')
    const fetchCall = execCalls.find(
      ([, , args]) =>
        (args as { tools?: Array<{ tool_slug?: string }> })?.tools?.[0]?.tool_slug ===
        'GMAIL_FETCH_EMAILS'
    )!
    expect(fetchCall[2]).toEqual({
      session_id: 'sess_acct',
      tools: [
        {
          tool_slug: 'GMAIL_FETCH_EMAILS',
          connected_account_id: 'ca_work_1',
          arguments: { user_id: 'me', max_results: 50 }
        }
      ]
    })

    // Also verify top-level `account` routing never pollutes Gmail inner `user_id`
    const { mcp: topMcp, callTool: topCallTool } = createMockMcp(
      makeToolRouterTools({ topLevelAccountKey: 'account' }),
      (_server, toolName) => {
        if (toolName === 'COMPOSIO_SEARCH_TOOLS') return makeSearchResponse('sess_top')
        return jsonResult({
          successful: true,
          data: { results: [{ response: { successful: true, data: { messages: [] } } }] }
        })
      }
    )
    const topAdapter = createMcpEmailSyncAdapter({
      mcp: topMcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router',
      toolkit: 'gmail',
      connectedAccountId: 'ca_top_2'
    })
    await topAdapter.pullMessages()
    const topExecCall = topCallTool.mock.calls.find(
      ([, n]) => n === 'COMPOSIO_MULTI_EXECUTE_TOOL'
    )!
    expect(topExecCall[2]).toEqual({
      session_id: 'sess_top',
      account: 'ca_top_2',
      tools: [
        {
          tool_slug: 'GMAIL_FETCH_EMAILS',
          arguments: { user_id: 'me', max_results: 50 }
        }
      ]
    })
  })

  it('fails closed in probe() and execution methods when connectedAccountId is set without Composio account routing in schema', async () => {
    const { mcp, callTool } = createMockMcp(makeToolRouterTools(), () => {
      throw new Error('Should never invoke remote tool when account routing is unsupported')
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router',
      toolkit: 'gmail',
      connectedAccountId: 'ca_work_1'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.supportsConnectedAccountRouting).toBe(false)
    expect(probe.error).toMatch(/connected_account_id|account routing/i)

    await expect(adapter.pullMessages()).rejects.toThrow(/connected_account_id|account routing/i)
    await expect(
      adapter.sendEmail({ to: [{ email: 'a@b.com' }], subject: 'Hi', body: 'Hello' })
    ).rejects.toThrow(/connected_account_id|account routing/i)
    expect(callTool).not.toHaveBeenCalled()
  })

  it('fails closed for direct preset when connectedAccountId is set without routing key in schema', async () => {
    const { mcp, callTool } = createMockMcp(GMAIL_TOOLS, () => {
      throw new Error('Should never invoke direct tool without routing key')
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'gmail-mcp',
      preset: 'composio-gmail',
      connectedAccountId: 'ca_work_1'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.supportsConnectedAccountRouting).toBe(false)
    await expect(adapter.pullMessages()).rejects.toThrow(/connected_account_id|account routing/i)
    expect(callTool).not.toHaveBeenCalled()
  })

  it('caps pagination at 10 pages', async () => {
    let pageCalls = 0
    const { mcp } = createMockMcp(GMAIL_TOOLS, (_server, toolName) => {
      if (toolName === 'GMAIL_FETCH_EMAILS') {
        pageCalls++
        return jsonResult({
          successful: true,
          data: {
            messages: [
              {
                id: `gm_${pageCalls}`,
                threadId: `th_${pageCalls}`,
                labelIds: ['INBOX'],
                snippet: `Page ${pageCalls}`
              }
            ],
            nextPageToken: `tok_${pageCalls}`
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'gmail-mcp',
      preset: 'composio-gmail'
    })

    const result = await adapter.pullMessages({ hydrateBodies: false })
    expect(pageCalls).toBe(10)
    expect(result.messages).toHaveLength(10)
  })
})

describe('Custom MCP (custom)', () => {
  it('executes user-mapped tool names with schema-driven argument binding and explicit custom argMap', async () => {
    const customToolsDescriptors: ExtensionMcpToolDescriptor[] = [
      {
        name: 'my_list',
        inputSchema: {
          type: 'object',
          properties: { page_limit: { type: 'number' }, search_text: { type: 'string' } }
        }
      },
      {
        name: 'my_send',
        inputSchema: {
          type: 'object',
          properties: {
            recipients: { type: 'array', items: { type: 'string' } },
            title: { type: 'string' },
            text_content: { type: 'string' }
          }
        }
      },
      {
        name: 'my_trash',
        inputSchema: {
          type: 'object',
          properties: { mail_uid: { type: 'string' } }
        }
      }
    ]

    const { mcp, callTool } = createMockMcp(customToolsDescriptors, (_server, toolName) => {
      if (toolName === 'my_list') {
        return jsonResult({
          items: [
            {
              id: 'c_1',
              from: 'a@example.com',
              to: ['b@example.com'],
              subject: 'Custom Mail',
              textBody: 'Hello custom',
              date: '2026-12-30T12:00:00Z',
              isRead: true
            }
          ]
        })
      }
      if (toolName === 'my_send') return jsonResult({ id: 'c_sent' })
      if (toolName === 'my_trash') return jsonResult({ ok: true })
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'custom-mail',
      preset: 'custom',
      customTools: {
        listMessages: 'my_list',
        sendEmail: 'my_send',
        trashMessage: 'my_trash',
        argMap: {
          my_list: { maxResults: 'page_limit', query: 'search_text' },
          my_send: { to: 'recipients', subject: 'title', body: 'text_content' },
          my_trash: { messageId: 'mail_uid' }
        }
      }
    })

    const pulled = await adapter.pullMessages({ query: 'invoice', maxMessages: 20 })
    expect(pulled.messages).toHaveLength(1)
    expect(pulled.messages[0].remoteId).toBe('c_1')
    expect(callTool).toHaveBeenCalledWith(
      'custom-mail',
      'my_list',
      { search_text: 'invoice', page_limit: 20 },
      undefined
    )

    await adapter.sendEmail({
      to: [{ email: 'x@example.com' }],
      subject: 'Subj',
      body: 'Body'
    })
    expect(callTool).toHaveBeenCalledWith(
      'custom-mail',
      'my_send',
      { recipients: ['x@example.com'], title: 'Subj', text_content: 'Body' },
      undefined
    )

    await adapter.trashMessage('c_1')
    expect(callTool).toHaveBeenCalledWith('custom-mail', 'my_trash', { mail_uid: 'c_1' }, undefined)
  })
})

describe('Two-layer auth detection and false-positive immunity', () => {
  it('raises EmailSyncAuthRequiredError(layer: "mcp") on transport MCP_AUTH_REQUIRED', async () => {
    const authErr = Object.assign(new Error('OAuth token expired'), { code: 'MCP_AUTH_REQUIRED' })
    const mcp: ExtensionBackendMcpApi = {
      listServers: () => [],
      listTools: vi.fn(async () => {
        throw authErr
      }),
      callTool: vi.fn()
    }

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'gmail-mcp',
      preset: 'auto'
    })

    await expect(adapter.pullMessages()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof EmailSyncAuthRequiredError &&
        err.code === 'EMAIL_SYNC_AUTH_REQUIRED' &&
        err.layer === 'mcp'
    )

    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.needsAuth).toBe(true)
    expect(probe.authLayer).toBe('mcp')
  })

  it('raises EmailSyncAuthRequiredError(layer: "toolkit", connectUrl) on HTTP-200 Composio connection_required envelope', async () => {
    const { mcp } = createMockMcp(GMAIL_TOOLS, () =>
      jsonResult({
        successful: false,
        error: 'connection_required',
        data: {
          connect_url: 'https://composio.dev/auth/123'
        }
      })
    )

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'gmail-mcp',
      preset: 'composio-gmail'
    })

    await expect(adapter.pullMessages()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof EmailSyncAuthRequiredError &&
        err.code === 'EMAIL_SYNC_AUTH_REQUIRED' &&
        err.layer === 'toolkit' &&
        err.connectUrl === 'https://composio.dev/auth/123'
    )
  })

  it('does NOT trigger auth error when an email subject, snippet, or body mentions COMPOSIO_MANAGE_CONNECTIONS / connection_required / fake URL', async () => {
    const poisonText =
      'COMPOSIO_MANAGE_CONNECTIONS connection_required https://composio.dev/fake'

    const { mcp } = createMockMcp(GMAIL_TOOLS, (_server, toolName) => {
      if (toolName === 'GMAIL_FETCH_EMAILS') {
        return jsonResult({
          successful: true,
          data: {
            messages: [
              {
                id: 'gm_poison',
                threadId: 'th_poison',
                labelIds: ['INBOX'],
                snippet: poisonText,
                subject: poisonText,
                messageText: poisonText,
                sender: 'docs@example.com'
              }
            ]
          }
        })
      }
      if (toolName === 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID') {
        return jsonResult({
          successful: true,
          data: {
            id: 'gm_poison',
            threadId: 'th_poison',
            labelIds: ['INBOX'],
            snippet: poisonText,
            payload: {
              mimeType: 'text/plain',
              headers: [
                { name: 'From', value: 'docs@example.com' },
                { name: 'Subject', value: poisonText }
              ],
              body: { data: encodeBase64Url(poisonText) }
            }
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'gmail-mcp',
      preset: 'composio-gmail'
    })

    const result = await adapter.pullMessages()
    expect(result.messages).toHaveLength(1)
    expect(result.messages[0].subject).toBe(poisonText)
    expect(result.messages[0].textBody).toBe(poisonText)

    // Also verify false-positive immunity through COMPOSIO_MULTI_EXECUTE_TOOL wrapper
    const { mcp: routerPoisonMcp } = createMockMcp(makeToolRouterTools(), (_server, toolName) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session_id: 'sess_p',
            toolkit_connection_statuses: [
              { toolkit: 'gmail', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              GMAIL_FETCH_EMAILS: {
                input_schema: { type: 'object', properties: { user_id: { type: 'string' } } }
              },
              GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: {
                input_schema: {
                  type: 'object',
                  properties: { user_id: { type: 'string' }, message_id: { type: 'string' } }
                }
              }
            }
          }
        })
      }
      return jsonResult({
        successful: true,
        data: {
          results: [
            {
              response: {
                successful: true,
                data: {
                  messages: [
                    {
                      id: 'gm_rp',
                      threadId: 'th_rp',
                      labelIds: ['INBOX'],
                      subject: poisonText,
                      snippet: poisonText,
                      messageText: poisonText,
                      sender: 'alerts@example.com'
                    }
                  ]
                }
              }
            }
          ]
        }
      })
    })
    const routerPoisonAdapter = createMcpEmailSyncAdapter({
      mcp: routerPoisonMcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })
    const routerResult = await routerPoisonAdapter.pullMessages()
    expect(routerResult.messages).toHaveLength(1)
    expect(routerResult.messages[0].textBody).toBe(poisonText)
  })

  it('raises toolkit auth error when target toolkit is inactive in COMPOSIO_SEARCH_TOOLS, without failing when an unrelated email toolkit is inactive', async () => {
    const { mcp: inactiveTargetMcp } = createMockMcp(makeToolRouterTools(), () =>
      jsonResult({
        successful: true,
        data: {
          toolkit_connection_statuses: [
            {
              toolkit: 'zohomail',
              has_active_connection: false,
              status: 'not_connected',
              connect_url: 'https://composio.dev/auth/zoho'
            }
          ],
          tool_schemas: {}
        }
      })
    )

    const inactiveAdapter = createMcpEmailSyncAdapter({
      mcp: inactiveTargetMcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router',
      toolkit: 'zohomail'
    })
    await expect(inactiveAdapter.pullMessages()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof EmailSyncAuthRequiredError &&
        err.layer === 'toolkit' &&
        err.connectUrl === 'https://composio.dev/auth/zoho'
    )

    const { mcp: mixedMcp } = createMockMcp(makeToolRouterTools(), (_server, toolName) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            toolkit_connection_statuses: [
              { toolkit: 'gmail', has_active_connection: true, status: 'active' },
              {
                toolkit: 'outlook',
                has_active_connection: false,
                status: 'not_connected',
                connect_url: 'https://composio.dev/auth/outlook'
              }
            ],
            tool_schemas: {
              GMAIL_FETCH_EMAILS: {
                input_schema: { type: 'object', properties: { user_id: { type: 'string' } } }
              }
            }
          }
        })
      }
      return jsonResult({
        successful: true,
        data: { results: [{ response: { successful: true, data: { messages: [] } } }] }
      })
    })

    const gmailAdapter = createMcpEmailSyncAdapter({
      mcp: mixedMcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })
    const probe = await gmailAdapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.toolkit).toBe('gmail')
    expect(probe.discoveredToolkits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ toolkit: 'gmail', connected: true }),
        expect.objectContaining({
          toolkit: 'outlook',
          connected: false,
          connectUrl: 'https://composio.dev/auth/outlook'
        })
      ])
    )
  })

  it('preserves discoveredToolkits and auto-selected toolkit on probe() when Tool Router requires auth', async () => {
    const { mcp } = createMockMcp(makeToolRouterTools(), () =>
      jsonResult({
        successful: true,
        data: {
          toolkit_connection_statuses: [
            {
              toolkit: 'gmail',
              has_active_connection: false,
              status: 'not_connected',
              connect_url: 'https://composio.dev/auth/gmail'
            }
          ],
          tool_schemas: {
            GMAIL_FETCH_EMAILS: {
              input_schema: { type: 'object', properties: { user_id: { type: 'string' } } }
            }
          }
        }
      })
    )

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router'
    })
    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.needsAuth).toBe(true)
    expect(probe.authLayer).toBe('toolkit')
    expect(probe.toolkit).toBe('gmail')
    expect(probe.connectUrl).toBe('https://composio.dev/auth/gmail')
    expect(probe.discoveredToolkits).toEqual([
      expect.objectContaining({
        toolkit: 'gmail',
        connected: false,
        connectUrl: 'https://composio.dev/auth/gmail'
      })
    ])
  })

  it('matches underscored multi-word toolkit prefixes without creating phantom duplicates', async () => {
    const { mcp } = createMockMcp(makeToolRouterTools(), (_server, toolName) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session_id: 'sess_ym',
            toolkit_connection_statuses: [
              { toolkit: 'yahoo_mail', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              YAHOO_MAIL_LIST_EMAILS: {
                input_schema: { type: 'object', properties: { limit: { type: 'number' } } }
              },
              YAHOO_MAIL_SEND_EMAIL: {
                input_schema: {
                  type: 'object',
                  properties: {
                    to: { type: 'string' },
                    subject: { type: 'string' },
                    body: { type: 'string' }
                  }
                }
              }
            }
          }
        })
      }
      return jsonResult({
        successful: true,
        data: { results: [{ response: { successful: true, data: { emails: [] } } }] }
      })
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio-router',
      preset: 'composio-tool-router'
    })
    const probe = await adapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.toolkit).toBe('yahoo_mail')
    expect(probe.discoveredToolkits?.map((t) => t.toolkit)).toEqual(['yahoo_mail'])
    expect(probe.matchedTools.listMessages).toBe('YAHOO_MAIL_LIST_EMAILS')
    expect(probe.matchedTools.sendEmail).toBe('YAHOO_MAIL_SEND_EMAIL')
  })
})

describe('review hardening regressions', () => {
  it('skips Outlook isDraft: true messages and preserves stub metadata when getMessage returns a partial payload', async () => {
    const { mcp } = createMockMcp(OUTLOOK_TOOLS, (_server, toolName, args) => {
      if (toolName === 'OUTLOOK_LIST_MESSAGES') {
        return jsonResult({
          value: [
            {
              id: 'ol_draft',
              isDraft: true,
              parentFolderId: 'AQMkADAwATM3ZmYAZS0x',
              subject: 'Draft hidden by opaque folder id',
              isRead: true
            },
            {
              id: 'ol_sent_unread',
              conversationId: 'conv_sent',
              parentFolderName: 'Sent Items',
              from: { emailAddress: { name: 'Me', address: 'me@contoso.com' } },
              toRecipients: [{ emailAddress: { address: 'alice@contoso.com' } }],
              subject: 'Proposal Sent',
              bodyPreview: 'Stub preview',
              receivedDateTime: '2026-12-20T09:00:00.000Z',
              isRead: false,
              flag: { flagStatus: 'flagged' }
            }
          ]
        })
      }
      if (toolName === 'OUTLOOK_GET_MESSAGE') {
        expect(args?.message_id).toBe('ol_sent_unread')
        // Partial payload omitting folder, isRead, flag, date, subject, from, to
        return jsonResult({
          id: 'ol_sent_unread',
          body: { contentType: 'Text', content: 'Full proposal body' }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'outlook-mcp',
      preset: 'composio-outlook'
    })

    const pulled = await adapter.pullMessages()
    expect(pulled.messages).toHaveLength(1)
    expect(pulled.messages[0]).toMatchObject({
      remoteId: 'ol_sent_unread',
      folder: 'sent',
      isRead: false,
      isStarred: true,
      subject: 'Proposal Sent',
      date: '2026-12-20T09:00:00.000Z',
      from: { name: 'Me', email: 'me@contoso.com' },
      to: [{ email: 'alice@contoso.com' }],
      textBody: 'Full proposal body'
    })
  })

  it('maps GMAIL_BATCH_MODIFY_MESSAGES ids[] and requires remoteThreadId for GMAIL_MODIFY_THREAD_LABELS', async () => {
    const batchTools: ExtensionMcpToolDescriptor[] = [
      {
        name: 'GMAIL_BATCH_MODIFY_MESSAGES',
        inputSchema: {
          type: 'object',
          properties: {
            user_id: { type: 'string' },
            ids: { type: 'array', items: { type: 'string' } },
            add_label_ids: { type: 'array', items: { type: 'string' } },
            remove_label_ids: { type: 'array', items: { type: 'string' } }
          }
        }
      }
    ]
    const batchMock = createMockMcp(batchTools, () => jsonResult({ successful: true, data: {} }))
    const batchAdapter = createMcpEmailSyncAdapter({
      mcp: batchMock.mcp,
      serverName: 'gmail-batch',
      preset: 'composio-gmail'
    })
    await batchAdapter.modifyMessage('gm_42', { isRead: true, isStarred: true })
    expect(batchMock.callTool).toHaveBeenCalledWith(
      'gmail-batch',
      'GMAIL_BATCH_MODIFY_MESSAGES',
      {
        user_id: 'me',
        ids: ['gm_42'],
        add_label_ids: ['STARRED'],
        remove_label_ids: ['UNREAD']
      },
      undefined
    )

    const threadTools: ExtensionMcpToolDescriptor[] = [
      {
        name: 'GMAIL_MODIFY_THREAD_LABELS',
        inputSchema: {
          type: 'object',
          properties: {
            user_id: { type: 'string' },
            thread_id: { type: 'string' },
            add_label_ids: { type: 'array', items: { type: 'string' } },
            remove_label_ids: { type: 'array', items: { type: 'string' } }
          }
        }
      }
    ]
    const threadMock = createMockMcp(threadTools, () => jsonResult({ successful: true, data: {} }))
    const threadAdapter = createMcpEmailSyncAdapter({
      mcp: threadMock.mcp,
      serverName: 'gmail-thread',
      preset: 'composio-gmail'
    })

    // Missing remoteThreadId must fail instead of putting messageId into thread_id.
    await expect(threadAdapter.modifyMessage('gm_42', { isRead: true })).rejects.toThrow(
      /remoteThreadId/
    )
    expect(threadMock.callTool).not.toHaveBeenCalled()

    await threadAdapter.modifyMessage('gm_42', {
      isRead: true,
      remoteThreadId: 'thr_real_99'
    })
    expect(threadMock.callTool).toHaveBeenCalledWith(
      'gmail-thread',
      'GMAIL_MODIFY_THREAD_LABELS',
      {
        user_id: 'me',
        thread_id: 'thr_real_99',
        remove_label_ids: ['UNREAD']
      },
      undefined
    )
  })

  it('applies lookbackDays query/filter and skips Trash on default pullMessages while keeping Trash in searchMessages/getMessage', async () => {
    const gmailMock = createMockMcp(GMAIL_TOOLS, (_server, toolName) => {
      if (toolName === 'GMAIL_FETCH_EMAILS') {
        return jsonResult({
          successful: true,
          data: {
            messages: [
              { id: 'gm_inbox', labelIds: ['INBOX'], snippet: 'Active' },
              { id: 'gm_trash', labelIds: ['TRASH'], snippet: 'Trashed' }
            ]
          }
        })
      }
      if (toolName === 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID') {
        return jsonResult({
          successful: true,
          data: {
            id: 'gm_trash',
            labelIds: ['TRASH'],
            payload: {
              mimeType: 'text/plain',
              body: { data: encodeBase64Url('Trashed body') }
            }
          }
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })

    const gmailAdapter = createMcpEmailSyncAdapter({
      mcp: gmailMock.mcp,
      serverName: 'gmail-mcp',
      preset: 'composio-gmail'
    })
    const pulledGmail = await gmailAdapter.pullMessages({ lookbackDays: 7, hydrateBodies: false })
    expect(pulledGmail.messages.map((m) => m.remoteId)).toEqual(['gm_inbox'])
    const listArgs = gmailMock.callTool.mock.calls[0][2] as Record<string, unknown>
    expect(String(listArgs.query)).toMatch(/^after:\d{4}\/\d{2}\/\d{2} -in:trash -in:spam$/)
    expect(listArgs.include_spam_trash).toBe(false)

    const searchedGmail = await gmailAdapter.searchMessages('Trashed', 10)
    expect(searchedGmail.map((m) => m.remoteId)).toEqual(['gm_inbox', 'gm_trash'])
    const fetchedTrash = await gmailAdapter.getMessage('gm_trash')
    expect(fetchedTrash?.folder).toBe('trash')

    const outlookMock = createMockMcp(OUTLOOK_TOOLS, (_server, toolName) => {
      if (toolName === 'OUTLOOK_LIST_MESSAGES') {
        return jsonResult({
          value: [
            {
              id: 'ol_inbox',
              parentFolderName: 'Inbox',
              subject: 'Kept',
              body: { contentType: 'Text', content: 'Inbox body' }
            },
            {
              id: 'ol_trash',
              parentFolderName: 'Deleted Items',
              subject: 'Trashed',
              body: { contentType: 'Text', content: 'Trash body' }
            }
          ]
        })
      }
      throw new Error(`Unexpected tool: ${toolName}`)
    })
    const outlookAdapter = createMcpEmailSyncAdapter({
      mcp: outlookMock.mcp,
      serverName: 'outlook-mcp',
      preset: 'composio-outlook'
    })
    const pulledOutlook = await outlookAdapter.pullMessages({ lookbackDays: 14 })
    expect(pulledOutlook.messages.map((m) => m.remoteId)).toEqual(['ol_inbox'])
    const olArgs = outlookMock.callTool.mock.calls[0][2] as Record<string, unknown>
    expect(String(olArgs.filter)).toMatch(/^receivedDateTime ge \d{4}-\d{2}-\d{2}T/)
  })

  it('auto-routes composio-outlook preset through Tool Router with outlook-targeted search queries and primary_tool_slugs support', async () => {
    const searchQueriesSeen: unknown[] = []
    const { mcp } = createMockMcp(makeToolRouterTools(), (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        searchQueriesSeen.push(args)
        const serialized = JSON.stringify(args).toLowerCase()
        if (!serialized.includes('outlook')) {
          return jsonResult({
            successful: true,
            data: {
              session_id: 'sess_gmail_only',
              toolkit_connection_statuses: [
                { toolkit: 'gmail', has_active_connection: true, status: 'active' }
              ],
              tool_schemas: {
                GMAIL_FETCH_EMAILS: {
                  input_schema: { type: 'object', properties: { user_id: { type: 'string' } } }
                }
              }
            }
          })
        }
        return jsonResult({
          successful: true,
          data: {
            session_id: 'sess_ol_router',
            results: [
              {
                toolkit_connection_statuses: [
                  { toolkit: 'outlook', has_active_connection: true, status: 'active' }
                ],
                primary_tool_slugs: ['OUTLOOK_LIST_MESSAGES', 'OUTLOOK_GET_MESSAGE']
              }
            ],
            tool_schemas: {
              OUTLOOK_LIST_MESSAGES: {
                input_schema: {
                  type: 'object',
                  properties: { top: { type: 'number' }, filter: { type: 'string' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const items = args?.tools as Array<{ tool_slug: string; arguments: Record<string, unknown> }>
        if (items[0].tool_slug === 'OUTLOOK_LIST_MESSAGES') {
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'OUTLOOK_LIST_MESSAGES',
                  response: {
                    successful: true,
                    data: {
                      value: [
                        {
                          id: 'ol_tr_1',
                          subject: 'Outlook via Tool Router',
                          from: { emailAddress: { address: 'boss@contoso.com', name: 'Boss' } },
                          bodyPreview: 'Hello from Outlook',
                          receivedDateTime: '2026-12-30T10:00:00Z',
                          isRead: false
                        }
                      ]
                    }
                  }
                }
              ]
            }
          })
        }
        if (items[0].tool_slug === 'OUTLOOK_GET_MESSAGE') {
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'OUTLOOK_GET_MESSAGE',
                  response: {
                    successful: true,
                    data: {
                      id: 'ol_tr_1',
                      body: { contentType: 'Text', content: 'Full Outlook body' }
                    }
                  }
                }
              ]
            }
          })
        }
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-outlook'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(true)
    expect(probe.detectedPreset).toBe('composio-tool-router')
    expect(probe.toolkit).toBe('outlook')
    expect(probe.matchedTools.listMessages).toBe('OUTLOOK_LIST_MESSAGES')
    expect(probe.matchedTools.getMessage).toBe('OUTLOOK_GET_MESSAGE')
    expect(JSON.stringify(searchQueriesSeen[0]).toLowerCase()).toContain('outlook')

    const pulled = await adapter.pullMessages()
    expect(pulled.messages).toHaveLength(1)
    expect(pulled.messages[0]).toMatchObject({
      remoteId: 'ol_tr_1',
      subject: 'Outlook via Tool Router',
      textBody: 'Full Outlook body'
    })
  })

  it('probe() fails with actionable error when a direct preset matches zero tools on a non-Tool-Router server', async () => {
    const { mcp } = createMockMcp(GMAIL_TOOLS, () => jsonResult({}))
    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'gmail-only-mcp',
      preset: 'composio-outlook'
    })

    const probe = await adapter.probe()
    expect(probe.ok).toBe(false)
    expect(probe.error).toMatch(/no.*outlook|listMessages|composio-gmail/i)
  })

  it('passes lightweight metadata flags for Gmail listMessages, disables workbench offload, retries smaller on offloaded response, and parses object headers/preview', async () => {
    const routerToolsWithWorkbench: ExtensionMcpToolDescriptor[] = [
      {
        name: 'COMPOSIO_SEARCH_TOOLS',
        inputSchema: {
          type: 'object',
          properties: { queries: { type: 'array', items: { type: 'object' } } }
        }
      },
      {
        name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
        inputSchema: {
          type: 'object',
          properties: {
            session_id: { type: 'string' },
            sync_response_to_workbench: { type: 'boolean' },
            tools: { type: 'array', items: { type: 'object' } }
          }
        }
      }
    ]

    const listCalls: Array<{ meta: Record<string, unknown>; inner: Record<string, unknown> }> = []
    const { mcp } = createMockMcp(routerToolsWithWorkbench, (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session_id: 'sess_gm_offload',
            toolkit_connection_statuses: [
              { toolkit: 'gmail', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              GMAIL_FETCH_EMAILS: {
                input_schema: {
                  type: 'object',
                  properties: {
                    user_id: { type: 'string' },
                    query: { type: 'string' },
                    max_results: { type: 'number' },
                    include_payload: { type: 'boolean' },
                    verbose: { type: 'boolean' },
                    ids_only: { type: 'boolean' },
                    include_spam_trash: { type: 'boolean' }
                  }
                }
              },
              GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: {
                input_schema: {
                  type: 'object',
                  properties: {
                    user_id: { type: 'string' },
                    message_id: { type: 'string' }
                  }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const meta = (args ?? {}) as Record<string, unknown>
        const entry = (meta.tools as Array<{ tool_slug: string; arguments: Record<string, unknown> }>)[0]
        if (entry.tool_slug === 'GMAIL_FETCH_EMAILS') {
          listCalls.push({ meta, inner: entry.arguments })
          // First call simulates Composio offloading a large response to a workbench file
          if (listCalls.length === 1) {
            return jsonResult({
              successful: true,
              data: {
                results: [
                  {
                    tool_slug: 'GMAIL_FETCH_EMAILS',
                    response: {
                      successful: true,
                      data: {
                        saved_to_file: '/workbench/outputs/gmail_100.json',
                        message: 'Response too large; saved to file.'
                      }
                    }
                  }
                ]
              }
            })
          }
          // Retry with smaller page / ids_only returns inline messages (even JSON-stringified response!)
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'GMAIL_FETCH_EMAILS',
                  response: JSON.stringify({
                    successful: true,
                    data: {
                      messages: [
                        {
                          messageId: 'gm_inline_1',
                          threadId: 'gm_thr_1',
                          labelIds: ['INBOX', 'UNREAD'],
                          receiver: 'me@gmail.com',
                          headers: {
                            From: 'Sender <sender@example.com>',
                            Subject: 'Recovered Email',
                            Date: 'Wed, 30 Dec 2026 12:00:00 +0000'
                          },
                          preview: {
                            subject: 'Recovered Email',
                            body: 'Preview body snippet'
                          }
                        }
                      ]
                    }
                  })
                }
              ]
            }
          })
        }
        if (entry.tool_slug === 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID') {
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID',
                  response: {
                    successful: true,
                    data: {
                      id: 'gm_inline_1',
                      messageText: 'Full hydrated Gmail body'
                    }
                  }
                }
              ]
            }
          })
        }
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })

    const pulled = await adapter.pullMessages({ maxMessages: 100 })
    expect(listCalls).toHaveLength(2)
    expect(listCalls[0].meta.sync_response_to_workbench).toBe(false)
    expect(listCalls[0].inner.include_payload).toBe(false)
    expect(listCalls[0].inner.verbose).toBe(false)
    expect(Number(listCalls[1].inner.max_results)).toBeLessThan(100)
    expect(listCalls[1].inner.ids_only).toBeUndefined()

    expect(pulled.messages).toHaveLength(1)
    expect(pulled.messages[0]).toMatchObject({
      remoteId: 'gm_inline_1',
      subject: 'Recovered Email',
      from: { name: 'Sender', email: 'sender@example.com' },
      to: [{ email: 'me@gmail.com' }],
      snippet: 'Preview body snippet',
      textBody: 'Full hydrated Gmail body'
    })
  })

  it('throws a diagnostic error instead of silently returning 0 messages when listMessages stays offloaded', async () => {
    const { mcp } = createMockMcp(makeToolRouterTools(), (_server, toolName) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session_id: 'sess_stuck_offload',
            toolkit_connection_statuses: [
              { toolkit: 'gmail', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              GMAIL_FETCH_EMAILS: {
                input_schema: {
                  type: 'object',
                  properties: { user_id: { type: 'string' }, max_results: { type: 'number' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        return jsonResult({
          successful: true,
          data: {
            results: [
              {
                tool_slug: 'GMAIL_FETCH_EMAILS',
                response: {
                  successful: true,
                  data: {
                    file_path: '/workbench/outputs/too_large.json',
                    message: 'Response too large; saved to workbench.'
                  }
                }
              }
            ]
          }
        })
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })

    await expect(adapter.pullMessages({ maxMessages: 50 })).rejects.toThrow(/offload|too large|Max messages/i)
  })

  it('retries with smaller page size when Composio Tool Router offloads listMessages into remote_file_info and data_preview', async () => {
    const requestedTops: number[] = []
    const requestedTokens: Array<string | undefined> = []

    const { mcp } = createMockMcp(makeToolRouterTools(), (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session: { id: 'horn' },
            toolkit_connection_statuses: [
              { toolkit: 'outlook', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              OUTLOOK_LIST_MESSAGES: {
                input_schema: {
                  type: 'object',
                  properties: {
                    top: { type: 'number' },
                    filter: { type: 'string' },
                    page_token: { type: 'string' }
                  }
                }
              },
              OUTLOOK_GET_MESSAGE: {
                input_schema: {
                  type: 'object',
                  properties: { user_id: { type: 'string' }, message_id: { type: 'string' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const entry = (args?.tools as Array<{ tool_slug: string; arguments: Record<string, unknown> }>)[0]
        if (entry.tool_slug === 'OUTLOOK_LIST_MESSAGES') {
          const top = Number(entry.arguments.top)
          const pageToken = entry.arguments.page_token as string | undefined
          requestedTops.push(top)
          requestedTokens.push(pageToken)

          if (top > 15) {
            return jsonResult({
              successful: true,
              data: {
                results: [
                  {
                    tool_slug: 'OUTLOOK_LIST_MESSAGES',
                    index: 0,
                    response: {
                      successful: true,
                      data_preview: {
                        value: [
                          {
                            id: 'ol_preview_only',
                            subject: 'Truncated preview sample',
                            from: { emailAddress: { address: 'a@example.com' } },
                            bodyPreview: 'Preview sample',
                            receivedDateTime: '2026-12-30T10:00:00Z',
                            isRead: true
                          }
                        ]
                      }
                    },
                    structure_info: {
                      data_structure: { type: 'object', properties: { value: { type: 'array' } } },
                      note: "This shows the complete structure of this tool's response data in the saved file"
                    },
                    instruction:
                      'Use structure_info (schema) and data_preview (samples) to understand the result, then process the remote response file.'
                  }
                ],
                remote_file_info: {
                  message:
                    'Complete response was large (18215 tokens). Full data saved to sandbox in /mnt/files/mex/real.json.',
                  file_path: '/mnt/files/mex/real.json',
                  filename: 'real.json'
                }
              }
            })
          }

          if (!pageToken) {
            return jsonResult({
              successful: true,
              data: {
                results: [
                  {
                    tool_slug: 'OUTLOOK_LIST_MESSAGES',
                    index: 0,
                    response: {
                      successful: true,
                      data: {
                        next_page_token: 'tok_page_2',
                        value: [
                          {
                            id: 'ol_p1_1',
                            subject: 'Page 1 Email',
                            from: { emailAddress: { address: 'alice@example.com', name: 'Alice' } },
                            bodyPreview: 'First page body preview',
                            receivedDateTime: '2026-12-31T10:00:00Z',
                            isRead: false
                          }
                        ]
                      }
                    }
                  }
                ]
              }
            })
          }

          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'OUTLOOK_LIST_MESSAGES',
                  index: 0,
                  response: {
                    successful: true,
                    data: {
                      value: [
                        {
                          id: 'ol_p2_1',
                          subject: 'Page 2 Email',
                          from: { emailAddress: { address: 'bob@example.com', name: 'Bob' } },
                          bodyPreview: 'Second page body preview',
                          receivedDateTime: '2026-12-30T09:00:00Z',
                          isRead: true
                        }
                      ]
                    }
                  }
                }
              ]
            }
          })
        }
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-outlook',
      toolkit: 'outlook'
    })

    const pulled = await adapter.pullMessages({ maxMessages: 100, hydrateBodies: false })
    expect(requestedTops).toEqual([100, 15, 15])
    expect(requestedTokens).toEqual([undefined, undefined, 'tok_page_2'])
    expect(pulled.messages.map((m) => m.remoteId)).toEqual(['ol_p1_1', 'ol_p2_1'])
  })

  it('detects outer remote_file_info offload even when results[0].response omits data_preview', async () => {
    let attempts = 0
    const { mcp } = createMockMcp(makeToolRouterTools(), (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session_id: 'warn',
            toolkit_connection_statuses: [
              { toolkit: 'gmail', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              GMAIL_FETCH_EMAILS: {
                input_schema: {
                  type: 'object',
                  properties: {
                    user_id: { type: 'string' },
                    max_results: { type: 'number' },
                    ids_only: { type: 'boolean' }
                  }
                }
              },
              GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: {
                input_schema: {
                  type: 'object',
                  properties: { user_id: { type: 'string' }, message_id: { type: 'string' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const entry = (args?.tools as Array<{ tool_slug: string; arguments: Record<string, unknown> }>)[0]
        if (entry.tool_slug === 'GMAIL_FETCH_EMAILS') {
          attempts++
          if (attempts === 1) {
            return jsonResult({
              successful: true,
              data: {
                results: [
                  {
                    tool_slug: 'GMAIL_FETCH_EMAILS',
                    index: 0,
                    response: { successful: true }
                  }
                ],
                remote_file_info: {
                  file_path: '/mnt/files/mex/rule.json',
                  message: 'Complete response was large (24890 tokens). Full data saved to sandbox.'
                }
              }
            })
          }
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'GMAIL_FETCH_EMAILS',
                  index: 0,
                  response: {
                    successful: true,
                    data: {
                      messages: [
                        {
                          messageId: 'gm_outer_1',
                          threadId: 'gm_thr_outer_1',
                          labelIds: ['INBOX']
                        }
                      ]
                    }
                  }
                }
              ]
            }
          })
        }
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })

    const pulled = await adapter.pullMessages({ maxMessages: 100, hydrateBodies: false })
    expect(attempts).toBe(2)
    expect(pulled.messages.map((m) => m.remoteId)).toEqual(['gm_outer_1'])
  })

  it('retries searchMessages with smaller limit when Composio offloads response into data_preview', async () => {
    const requestedLimits: number[] = []
    const { mcp } = createMockMcp(makeToolRouterTools(), (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session_id: 'horn',
            toolkit_connection_statuses: [
              { toolkit: 'outlook', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              OUTLOOK_SEARCH_MESSAGES: {
                input_schema: {
                  type: 'object',
                  properties: {
                    query: { type: 'string' },
                    top: { type: 'number' }
                  }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const entry = (args?.tools as Array<{ tool_slug: string; arguments: Record<string, unknown> }>)[0]
        if (entry.tool_slug === 'OUTLOOK_SEARCH_MESSAGES') {
          const top = Number(entry.arguments.top)
          requestedLimits.push(top)
          if (top > 15) {
            return jsonResult({
              successful: true,
              data: {
                results: [
                  {
                    tool_slug: 'OUTLOOK_SEARCH_MESSAGES',
                    response: {
                      successful: true,
                      data_preview: { value: [] }
                    },
                    structure_info: { note: 'saved in file' }
                  }
                ],
                remote_file_info: { file_path: '/mnt/files/mex/search.json' }
              }
            })
          }
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'OUTLOOK_SEARCH_MESSAGES',
                  response: {
                    successful: true,
                    data: {
                      value: [
                        {
                          id: 'ol_search_1',
                          subject: 'Invoice #42',
                          from: { emailAddress: { address: 'billing@example.com' } },
                          bodyPreview: 'Your invoice is attached.',
                          receivedDateTime: '2026-12-30T12:00:00Z',
                          isRead: true
                        }
                      ]
                    }
                  }
                }
              ]
            }
          })
        }
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-outlook',
      toolkit: 'outlook'
    })

    const results = await adapter.searchMessages('invoice', 25)
    expect(requestedLimits).toEqual([25, 15])
    expect(results).toHaveLength(1)
    expect(results[0].remoteId).toBe('ol_search_1')
  })

  it('hydrates getMessage from data_preview without broken HTML when Composio offloads a large single message', async () => {
    const { mcp } = createMockMcp(makeToolRouterTools(), (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session_id: 'horn',
            toolkit_connection_statuses: [
              { toolkit: 'outlook', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              OUTLOOK_GET_MESSAGE: {
                input_schema: {
                  type: 'object',
                  properties: { user_id: { type: 'string' }, message_id: { type: 'string' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const entry = (args?.tools as Array<{ tool_slug: string; arguments: Record<string, unknown> }>)[0]
        if (entry.tool_slug === 'OUTLOOK_GET_MESSAGE') {
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'OUTLOOK_GET_MESSAGE',
                  index: 0,
                  response: {
                    successful: true,
                    data_preview: {
                      id: 'ol_huge_1',
                      subject: 'Big Newsletter',
                      from: { emailAddress: { address: 'news@example.com', name: 'News' } },
                      bodyPreview: 'Readable summary of the newsletter.',
                      body: {
                        contentType: 'html',
                        content: '<html><head><style>body { margin: 0; font-family: sans-serif; /* truncated...'
                      },
                      receivedDateTime: '2026-12-31T08:00:00Z',
                      isRead: false
                    }
                  },
                  structure_info: { note: 'saved in file' },
                  instruction: 'Use structure_info and data_preview...'
                }
              ],
              remote_file_info: {
                file_path: '/mnt/files/mex/flow.json',
                message: 'Complete response was large (13744 tokens).'
              }
            }
          })
        }
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-outlook',
      toolkit: 'outlook'
    })

    const msg = await adapter.getMessage('ol_huge_1')
    expect(msg).not.toBeNull()
    expect(msg).toMatchObject({
      remoteId: 'ol_huge_1',
      subject: 'Big Newsletter',
      textBody: 'Readable summary of the newsletter.'
    })
    expect(msg?.htmlBody).toBeUndefined()
  })

  it('extracts full message body via COMPOSIO_REMOTE_WORKBENCH when getMessage offloads to remote_file_info', async () => {
    const workbenchCalls: Array<Record<string, unknown>> = []
    const routerTools: ExtensionMcpToolDescriptor[] = [
      ...makeToolRouterTools(),
      {
        name: 'COMPOSIO_REMOTE_WORKBENCH',
        inputSchema: {
          type: 'object',
          properties: {
            code_to_execute: { type: 'string' },
            thought: { type: 'string' },
            session_id: { type: 'string' }
          }
        }
      }
    ]

    const { mcp } = createMockMcp(routerTools, (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session: { id: 'horn' },
            toolkit_connection_statuses: [
              { toolkit: 'outlook', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              OUTLOOK_GET_MESSAGE: {
                input_schema: {
                  type: 'object',
                  properties: { user_id: { type: 'string' }, message_id: { type: 'string' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        return jsonResult({
          successful: true,
          data: {
            results: [
              {
                tool_slug: 'OUTLOOK_GET_MESSAGE',
                index: 0,
                response: {
                  successful: true,
                  data_preview: {
                    id: 'ol_wb_1',
                    subject: 'LinkedIn Job Alert',
                    bodyPreview: 'Short 200-char preview...'
                  }
                },
                structure_info: { note: 'saved in file' }
              }
            ],
            remote_file_info: {
              file_path: '/mnt/files/mex/linkedin.json',
              message: 'Complete response was large (18000 tokens).'
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_REMOTE_WORKBENCH') {
        workbenchCalls.push(args ?? {})
        return jsonResult({
          successful: true,
          data: {
            stdout: JSON.stringify({
              id: 'ol_wb_1',
              subject: 'LinkedIn Job Alert',
              from: { emailAddress: { address: 'jobs@linkedin.com', name: 'LinkedIn' } },
              receivedDateTime: '2026-12-31T16:52:00Z',
              isRead: false,
              bodyPreview: 'Short 200-char preview...',
              textBody: 'Full extracted job listing details from LinkedIn.',
              htmlBody: '<div><p>Full extracted job listing details from LinkedIn.</p></div>'
            })
          }
        })
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-outlook',
      toolkit: 'outlook'
    })

    const msg = await adapter.getMessage('ol_wb_1')
    expect(workbenchCalls).toHaveLength(1)
    expect(workbenchCalls[0].session_id).toBe('horn')
    expect(String(workbenchCalls[0].code_to_execute)).toContain('/mnt/files/mex/linkedin.json')
    expect(msg).not.toBeNull()
    expect(msg).toMatchObject({
      remoteId: 'ol_wb_1',
      subject: 'LinkedIn Job Alert',
      textBody: 'Full extracted job listing details from LinkedIn.',
      htmlBody: '<div><p>Full extracted job listing details from LinkedIn.</p></div>'
    })
  })

  it('routes raw HTML in Gmail messageText into htmlBody and derives plain textBody', async () => {
    const { mcp } = createMockMcp(GMAIL_TOOLS, (_server, toolName) => {
      if (toolName === 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID') {
        return jsonResult({
          successful: true,
          data: {
            messageId: 'gm_raw_html_1',
            threadId: 'gm_thr_html_1',
            subject: 'Twitch Gift Sub',
            sender: 'Twitch <no-reply@twitch.tv>',
            to: 'me@gmail.com',
            labelIds: ['INBOX'],
            messageText:
              '<!doctype html><html><body><h1>Félicitations !</h1><p>Regardez maintenant</p></body></html>'
          }
        })
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-gmail'
    })

    const msg = await adapter.getMessage('gm_raw_html_1')
    expect(msg).not.toBeNull()
    expect(msg?.htmlBody).toContain('<h1>Félicitations !</h1>')
    expect(msg?.textBody).toContain('Félicitations !')
    expect(msg?.textBody).not.toMatch(/<!doctype/i)
  })

  it('reassembles chunked HTML across multiple COMPOSIO_REMOTE_WORKBENCH calls when htmlTotal exceeds one chunk', async () => {
    let wbCallCount = 0
    const routerTools: ExtensionMcpToolDescriptor[] = [
      ...makeToolRouterTools(),
      {
        name: 'COMPOSIO_REMOTE_WORKBENCH',
        inputSchema: {
          type: 'object',
          properties: {
            code_to_execute: { type: 'string' },
            thought: { type: 'string' },
            session_id: { type: 'string' }
          }
        }
      }
    ]

    const { mcp } = createMockMcp(routerTools, (_server, toolName) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session: { id: 'warn' },
            toolkit_connection_statuses: [
              { toolkit: 'gmail', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: {
                input_schema: {
                  type: 'object',
                  properties: { user_id: { type: 'string' }, message_id: { type: 'string' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        return jsonResult({
          successful: true,
          data: {
            results: [
              {
                tool_slug: 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID',
                response: {
                  successful: true,
                  data_preview: { messageId: 'gm_twitch_1', messageText: '<!doctype html>...' }
                }
              }
            ],
            remote_file_info: { file_path: '/mnt/files/mex/twitch.json' }
          }
        })
      }
      if (toolName === 'COMPOSIO_REMOTE_WORKBENCH') {
        wbCallCount++
        if (wbCallCount === 1) {
          return jsonResult({
            successful: true,
            data: {
              stdout: JSON.stringify({
                messageId: 'gm_twitch_1',
                threadId: 'gm_thr_twitch',
                subject: 'Twitch Gift Sub',
                sender: 'Twitch <no-reply@twitch.tv>',
                to: 'me@gmail.com',
                labelIds: ['INBOX'],
                textBody: 'Félicitations ! Regardez maintenant',
                htmlChunk: '<div><h1>Félicitations !</h1>',
                htmlTotal: 59
              })
            }
          })
        }
        return jsonResult({
          successful: true,
          data: {
            stdout: JSON.stringify({
              htmlChunk: '<p>Regardez maintenant</p></div>',
              htmlTotal: 59
            })
          }
        })
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })

    const msg = await adapter.getMessage('gm_twitch_1')
    expect(wbCallCount).toBe(2)
    expect(msg).not.toBeNull()
    expect(msg?.htmlBody).toBe('<div><h1>Félicitations !</h1><p>Regardez maintenant</p></div>')
    expect(msg?.textBody).toBe('Félicitations ! Regardez maintenant')
  })

  it('falls back to ids_only only after smaller metadata pages offload and still hydrates incomplete stubs even when shouldHydrate returns false', async () => {
    const listCalls: Array<Record<string, unknown>> = []
    const getMessageCalls: string[] = []

    const { mcp } = createMockMcp(makeToolRouterTools(), (_server, toolName, args) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          successful: true,
          data: {
            session_id: 'sess_ids_only_last_resort',
            toolkit_connection_statuses: [
              { toolkit: 'gmail', has_active_connection: true, status: 'active' }
            ],
            tool_schemas: {
              GMAIL_FETCH_EMAILS: {
                input_schema: {
                  type: 'object',
                  properties: {
                    user_id: { type: 'string' },
                    query: { type: 'string' },
                    max_results: { type: 'number' },
                    include_payload: { type: 'boolean' },
                    verbose: { type: 'boolean' },
                    ids_only: { type: 'boolean' }
                  }
                }
              },
              GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: {
                input_schema: {
                  type: 'object',
                  properties: { user_id: { type: 'string' }, message_id: { type: 'string' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        const entry = (args?.tools as Array<{ tool_slug: string; arguments: Record<string, unknown> }>)[0]
        if (entry.tool_slug === 'GMAIL_FETCH_EMAILS') {
          listCalls.push({ ...entry.arguments })
          // Offload every non-ids_only call (100, 15, 5), only succeed when ids_only is true
          if (entry.arguments.ids_only !== true) {
            return jsonResult({
              successful: true,
              data: {
                results: [
                  {
                    tool_slug: 'GMAIL_FETCH_EMAILS',
                    response: {
                      successful: true,
                      data_preview: { messages: [] }
                    }
                  }
                ],
                remote_file_info: { file_path: '/mnt/files/mex/list_offload.json' }
              }
            })
          }
          // Real Composio Gmail ids_only response contains ONLY messageId, threadId, display_url
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'GMAIL_FETCH_EMAILS',
                  response: {
                    successful: true,
                    data: {
                      messages: [
                        {
                          display_url: 'https://mail.google.com/mail/u/0/#inbox/gm_id_only_1',
                          messageId: 'gm_id_only_1',
                          threadId: 'gm_thr_only_1'
                        }
                      ]
                    }
                  }
                }
              ]
            }
          })
        }
        if (entry.tool_slug === 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID') {
          const id = String(entry.arguments.message_id)
          getMessageCalls.push(id)
          return jsonResult({
            successful: true,
            data: {
              results: [
                {
                  tool_slug: 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID',
                  response: {
                    successful: true,
                    data: {
                      messageId: id,
                      threadId: 'gm_thr_only_1',
                      sender: 'Netflix <info@members.netflix.com>',
                      to: 'me@gmail.com',
                      subject: 'NFL Netflix Gameday',
                      messageTimestamp: '2026-12-31T16:04:24Z',
                      labelIds: ['INBOX', 'UNREAD'],
                      messageText: 'Game starts soon.'
                    }
                  }
                }
              ]
            }
          })
        }
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })

    // Simulate a message whose body already exists on disk (shouldHydrate returns false)
    const pulled = await adapter.pullMessages({
      maxMessages: 100,
      shouldHydrate: () => false
    })

    // Must try 100 (no ids_only), 15 (no ids_only), 5 (no ids_only), THEN ids_only: true
    expect(listCalls.map((c) => ({ max: c.max_results, idsOnly: c.ids_only ?? false }))).toEqual([
      { max: 100, idsOnly: false },
      { max: 15, idsOnly: false },
      { max: 5, idsOnly: false },
      { max: 15, idsOnly: true }
    ])
    // Even though shouldHydrate returned false, incomplete ids_only stub MUST be hydrated
    expect(getMessageCalls).toEqual(['gm_id_only_1'])
    expect(pulled.messages).toHaveLength(1)
    expect(pulled.messages[0]).toMatchObject({
      remoteId: 'gm_id_only_1',
      from: { name: 'Netflix', email: 'info@members.netflix.com' },
      subject: 'NFL Netflix Gameday',
      date: '2026-12-31T16:04:24.000Z',
      isRead: false,
      labels: ['INBOX', 'UNREAD']
    })
  })

  it('surfaces nested per-tool errors and toolkit auth errors from COMPOSIO_MULTI_EXECUTE_TOOL wrapper failures', async () => {
    const routerTools: ExtensionMcpToolDescriptor[] = [
      {
        name: 'COMPOSIO_SEARCH_TOOLS',
        inputSchema: { type: 'object', properties: { queries: { type: 'array' } } }
      },
      {
        name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
        inputSchema: {
          type: 'object',
          properties: { tools: { type: 'array' }, session_id: { type: 'string' } }
        }
      }
    ]

    let nextPayload: Record<string, unknown> = {}

    const { mcp } = createMockMcp(routerTools, async (_server, toolName) => {
      if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
        return jsonResult({
          data: {
            session_id: 'sess_mail_err',
            tool_schemas: {
              GMAIL_FETCH_EMAILS: {
                tool_slug: 'GMAIL_FETCH_EMAILS',
                input_schema: {
                  type: 'object',
                  properties: { max_results: { type: 'number' } }
                }
              }
            }
          }
        })
      }
      if (toolName === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
        return jsonResult(nextPayload)
      }
      throw new Error(`Unexpected call: ${toolName}`)
    })

    const adapter = createMcpEmailSyncAdapter({
      mcp,
      serverName: 'composio',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    })

    nextPayload = {
      successful: false,
      error: '1 out of 1 tools failed',
      data: {
        results: [
          {
            tool_slug: 'GMAIL_FETCH_EMAILS',
            response: {
              successful: false,
              error: 'Gmail API 400: Invalid query parameter'
            }
          }
        ]
      }
    }
    await expect(adapter.pullMessages({ maxMessages: 10 })).rejects.toThrow(
      'Gmail API 400: Invalid query parameter'
    )

    nextPayload = {
      successful: false,
      error: '1 out of 1 tools failed',
      data: {
        results: [
          {
            tool_slug: 'GMAIL_FETCH_EMAILS',
            error: 'Invalid tool arguments'
          }
        ]
      }
    }
    await expect(adapter.pullMessages({ maxMessages: 10 })).rejects.toThrow(
      'Invalid tool arguments'
    )

    nextPayload = {
      successful: false,
      error: '1 out of 1 tools failed',
      data: {
        results: [
          {
            tool_slug: 'GMAIL_FETCH_EMAILS',
            response: {
              successful: false,
              error: 'No active connection for gmail'
            }
          }
        ]
      }
    }
    await expect(adapter.pullMessages({ maxMessages: 10 })).rejects.toThrow(
      EmailSyncAuthRequiredError
    )
  })
})
