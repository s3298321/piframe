import { describe, expect, it, vi } from 'vitest'
import {
  fetchOfficialExtensionCatalog,
  OFFICIAL_NPM_MAINTAINER,
  OFFICIAL_PACKAGE_PREFIX
} from '../../src/main/pi/catalog'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('fetchOfficialExtensionCatalog', () => {
  it('filters strictly to piframe-* packages maintained by s3298321 and rejects spoofed packages', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/-/v1/search')) {
        return jsonResponse({
          objects: [
            {
              package: {
                name: 'piframe-markdown',
                version: '1.2.0',
                description: 'Markdown editor',
                publisher: { username: OFFICIAL_NPM_MAINTAINER },
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            },
            {
              package: {
                name: 'other-tool',
                version: '1.0.0',
                description: 'Not a piframe extension',
                publisher: { username: OFFICIAL_NPM_MAINTAINER },
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            },
            {
              package: {
                name: 'piframe-evil',
                version: '9.9.9',
                description: `Mentions ${OFFICIAL_NPM_MAINTAINER} in description only`,
                publisher: { username: 'attacker' },
                maintainers: [{ username: 'attacker' }]
              }
            },
            {
              package: {
                name: 'piframe-transferred',
                version: '0.5.0',
                description: 'Listed in search but /latest maintainers changed',
                publisher: { username: OFFICIAL_NPM_MAINTAINER },
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            }
          ]
        })
      }

      if (url.endsWith('/piframe-markdown/latest')) {
        return jsonResponse({
          name: 'piframe-markdown',
          version: '1.2.0',
          description: 'Markdown editor',
          maintainers: [{ name: OFFICIAL_NPM_MAINTAINER }],
          piframe: {
            apiVersion: 1,
            topics: ['Writing', 'Research'],
            fileHandlers: [{ id: 'md', label: 'Markdown', extensions: ['.md'], entry: './dist/md.mjs' }],
            settingsTabs: [{ id: 'md-settings', label: 'Markdown', entry: './dist/settings.mjs' }]
          }
        })
      }

      if (url.endsWith('/piframe-transferred/latest')) {
        return jsonResponse({
          name: 'piframe-transferred',
          version: '0.5.0',
          description: 'Taken over on /latest',
          maintainers: [{ name: 'someone-else' }],
          piframe: {
            apiVersion: 1,
            topics: ['Coding']
          }
        })
      }

      return new Response('Not found', { status: 404 })
    })

    const result = await fetchOfficialExtensionCatalog({ fetchImpl: fetchMock as unknown as typeof fetch })

    expect(OFFICIAL_NPM_MAINTAINER).toBe('s3298321')
    expect(OFFICIAL_PACKAGE_PREFIX).toBe('piframe-')
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]).toEqual({
      name: 'piframe-markdown',
      version: '1.2.0',
      description: 'Markdown editor',
      installSpec: 'npm:piframe-markdown',
      topics: ['Writing', 'Research'],
      surfaces: ['File handler', 'Settings tab']
    })
    // Ensure spoofed package was never fetched for /latest
    const requestedUrls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(requestedUrls.some((u) => u.includes('piframe-evil'))).toBe(false)
    expect(requestedUrls.some((u) => u.includes('other-tool'))).toBe(false)
  })

  it('derives all surfaces, sorts topics by frequency desc then alphabetically, and sorts entries by name', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/-/v1/search')) {
        return jsonResponse({
          objects: [
            {
              package: {
                name: 'piframe-pdf',
                version: '0.2.0',
                description: 'PDF viewer',
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            },
            {
              package: {
                name: 'piframe-notebook',
                version: '0.3.0',
                description: 'Notebook editor',
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            },
            {
              package: {
                name: 'piframe-agent-tools',
                version: '0.1.0',
                description: 'Agent tools extension',
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            }
          ]
        })
      }

      if (url.endsWith('/piframe-pdf/latest')) {
        return jsonResponse({
          name: 'piframe-pdf',
          version: '0.2.0',
          description: 'PDF viewer',
          maintainers: [{ name: OFFICIAL_NPM_MAINTAINER }],
          piframe: {
            apiVersion: 1,
            topics: ['Science', 'Research', 'Study'],
            fileHandlers: [{ id: 'pdf', label: 'PDF', extensions: ['.pdf'], entry: './dist/pdf.mjs' }]
          }
        })
      }

      if (url.endsWith('/piframe-notebook/latest')) {
        return jsonResponse({
          name: 'piframe-notebook',
          version: '0.3.0',
          description: 'Notebook editor',
          maintainers: [{ name: OFFICIAL_NPM_MAINTAINER }],
          piframe: {
            apiVersion: 1,
            topics: ['Science', 'Coding', 'Research'],
            fileHandlers: [{ id: 'nb', label: 'Notebook', extensions: ['.ipynb'], entry: './dist/nb.mjs' }],
            workspaces: [{ id: 'ws', label: 'WS', entry: './dist/ws.mjs' }],
            chatBlocks: [{ id: 'cb', entry: './dist/cb.mjs' }],
            titleBarItems: [{ id: 'tb', label: 'Clock', entry: './dist/tb.mjs', windows: 'all' }]
          }
        })
      }

      if (url.endsWith('/piframe-agent-tools/latest')) {
        return jsonResponse({
          name: 'piframe-agent-tools',
          version: '0.1.0',
          description: 'Agent tools extension',
          maintainers: [{ name: OFFICIAL_NPM_MAINTAINER }],
          pi: { extensions: ['./dist/index.mjs'] },
          piframe: {
            apiVersion: 1,
            topics: ['Coding', 'Science']
          }
        })
      }

      return new Response('Not found', { status: 404 })
    })

    const result = await fetchOfficialExtensionCatalog({ fetchImpl: fetchMock as unknown as typeof fetch })

    expect(result.entries.map((e) => e.name)).toEqual([
      'piframe-agent-tools',
      'piframe-notebook',
      'piframe-pdf'
    ])
    // Science: 3, Coding: 2, Research: 2 (Coding before Research alphabetically), Study: 1
    expect(result.topics).toEqual(['Science', 'Coding', 'Research', 'Study'])
    expect(result.entries.find((e) => e.name === 'piframe-agent-tools')?.surfaces).toEqual(['Pi tools'])
    expect(result.entries.find((e) => e.name === 'piframe-notebook')?.surfaces).toEqual([
      'File handler',
      'Workspace',
      'Chat block',
      'Title bar'
    ])
  })

  it('tolerates partial /latest manifest failures without failing the catalog', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/-/v1/search')) {
        return jsonResponse({
          objects: [
            {
              package: {
                name: 'piframe-markdown',
                version: '1.0.0',
                description: 'Markdown',
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            },
            {
              package: {
                name: 'piframe-broken',
                version: '1.0.0',
                description: 'Broken manifest',
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            }
          ]
        })
      }

      if (url.endsWith('/piframe-markdown/latest')) {
        return jsonResponse({
          name: 'piframe-markdown',
          version: '1.0.0',
          description: 'Markdown',
          maintainers: [{ name: OFFICIAL_NPM_MAINTAINER }],
          piframe: { apiVersion: 1, topics: ['Writing'] }
        })
      }

      if (url.endsWith('/piframe-broken/latest')) {
        return new Response('Internal error', { status: 500 })
      }

      return new Response('Not found', { status: 404 })
    })

    const result = await fetchOfficialExtensionCatalog({ fetchImpl: fetchMock as unknown as typeof fetch })
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]?.name).toBe('piframe-markdown')
    expect(result.topics).toEqual(['Writing'])
  })

  it('falls back to sanitized keywords when piframe.topics is absent, and returns empty array if neither exist', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/-/v1/search')) {
        return jsonResponse({
          objects: [
            {
              package: {
                name: 'piframe-legacy',
                version: '0.1.0',
                description: 'Legacy extension',
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            },
            {
              package: {
                name: 'piframe-plain',
                version: '0.1.0',
                description: 'Plain extension',
                maintainers: [{ username: OFFICIAL_NPM_MAINTAINER }]
              }
            }
          ]
        })
      }

      if (url.endsWith('/piframe-legacy/latest')) {
        return jsonResponse({
          name: 'piframe-legacy',
          version: '0.1.0',
          description: 'Legacy extension',
          maintainers: [{ name: OFFICIAL_NPM_MAINTAINER }],
          keywords: ['piframe', 'pi-package', 'science', '  ']
        })
      }

      if (url.endsWith('/piframe-plain/latest')) {
        return jsonResponse({
          name: 'piframe-plain',
          version: '0.1.0',
          description: 'Plain extension',
          maintainers: [{ name: OFFICIAL_NPM_MAINTAINER }]
        })
      }

      return new Response('Not found', { status: 404 })
    })

    const result = await fetchOfficialExtensionCatalog({ fetchImpl: fetchMock as unknown as typeof fetch })
    expect(result.entries.find((e) => e.name === 'piframe-legacy')?.topics).toEqual(['Science'])
    expect(result.entries.find((e) => e.name === 'piframe-plain')?.topics).toEqual([])
  })

  it('throws a clear error when the npm search request fails', async () => {
    const fetchMock = vi.fn(async () => new Response('Service Unavailable', { status: 503 }))

    await expect(
      fetchOfficialExtensionCatalog({ fetchImpl: fetchMock as unknown as typeof fetch })
    ).rejects.toThrow(/npm/i)
  })
})
