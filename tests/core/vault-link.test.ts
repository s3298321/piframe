import { describe, expect, it } from 'vitest'
import { findVaultFileNode, resolveVaultFileHref } from '../../src/core/vault-link'
import type { VaultTreeNode } from '../../src/shared/types'

const VAULT = '/Users/dev/my vault'

describe('resolveVaultFileHref', () => {
  it('resolves vault-relative paths including dot segments, encoded spaces, and fragments', () => {
    expect(resolveVaultFileHref('BNP-Form.pdf', VAULT)).toBe('BNP-Form.pdf')
    expect(resolveVaultFileHref('./BNP-Form.pdf', VAULT)).toBe('BNP-Form.pdf')
    expect(resolveVaultFileHref('docs/sub/../BNP-Form.pdf', VAULT)).toBe('docs/BNP-Form.pdf')
    expect(resolveVaultFileHref('docs/My%20Form%20%231.pdf#page=2', VAULT)).toBe('docs/My Form #1.pdf')
    expect(resolveVaultFileHref('src/app.ts#L10-L20', VAULT)).toBe('src/app.ts')
    expect(resolveVaultFileHref('docs/notes.md?raw=1', VAULT)).toBe('docs/notes.md')
    expect(resolveVaultFileHref('100% report.pdf', VAULT)).toBe('100% report.pdf')
  })

  it('resolves absolute paths and file:// URLs strictly inside the vault', () => {
    expect(resolveVaultFileHref('/Users/dev/my vault/BNP-Form.pdf', VAULT)).toBe('BNP-Form.pdf')
    expect(resolveVaultFileHref('/Users/dev/my%20vault/docs/a.md#L12', VAULT)).toBe('docs/a.md')
    expect(resolveVaultFileHref('file:///Users/dev/my%20vault/BNP-Form.pdf', VAULT)).toBe('BNP-Form.pdf')
    expect(resolveVaultFileHref('file://localhost/Users/dev/my%20vault/docs/a.pdf#page=3', VAULT)).toBe(
      'docs/a.pdf'
    )
    expect(resolveVaultFileHref('C:\\Users\\dev\\vault\\docs\\a.pdf', 'C:\\Users\\dev\\vault')).toBe(
      'docs/a.pdf'
    )
    expect(resolveVaultFileHref('file:///C:/Users/dev/vault/BNP-Form.pdf', 'C:\\Users\\dev\\vault')).toBe(
      'BNP-Form.pdf'
    )
  })

  it('resolves piframe-asset://vault URLs and rejects other asset hosts', () => {
    expect(resolveVaultFileHref('piframe-asset://vault/BNP-Form.pdf', VAULT)).toBe('BNP-Form.pdf')
    expect(resolveVaultFileHref('piframe-asset://vault/docs/My%20Doc.pdf?v=1', VAULT)).toBe(
      'docs/My Doc.pdf'
    )
    expect(resolveVaultFileHref('piframe-asset://chat-media/img.png', VAULT)).toBeNull()
    expect(resolveVaultFileHref('piframe-asset://vault/../secret.txt', VAULT)).toBeNull()
  })

  it('rejects external URLs, fragments, vault escapes, and paths outside the vault', () => {
    expect(resolveVaultFileHref('https://example.com/BNP-Form.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('http://localhost:3000/BNP-Form.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('mailto:user@example.com', VAULT)).toBeNull()
    expect(resolveVaultFileHref('javascript:alert(1)', VAULT)).toBeNull()
    expect(resolveVaultFileHref('obsidian://open?file=BNP-Form.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('//example.com/BNP-Form.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('#section', VAULT)).toBeNull()
    expect(resolveVaultFileHref('?query=1', VAULT)).toBeNull()
    expect(resolveVaultFileHref('../outside.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('docs/../../outside.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('/etc/hosts', VAULT)).toBeNull()
    expect(resolveVaultFileHref('/Users/dev/my vault-other/BNP-Form.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('/Users/dev/my vault/../other/BNP-Form.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('/Users/dev/my vault', VAULT)).toBeNull()
    expect(resolveVaultFileHref('file:///etc/hosts', VAULT)).toBeNull()
    expect(resolveVaultFileHref('file:///Users/dev/my%20vault-other/BNP-Form.pdf', VAULT)).toBeNull()
    expect(resolveVaultFileHref('file://remote-host/Users/dev/my%20vault/BNP-Form.pdf', VAULT)).toBeNull()
  })
})

describe('findVaultFileNode', () => {
  const tree: VaultTreeNode[] = [
    {
      path: 'docs',
      name: 'docs',
      kind: 'folder',
      extension: '',
      mtimeMs: 1,
      children: [
        {
          path: 'docs/report.md',
          name: 'report.md',
          kind: 'file',
          extension: 'md',
          mtimeMs: 1
        }
      ]
    },
    {
      path: 'BNP-Form.pdf',
      name: 'BNP-Form.pdf',
      kind: 'file',
      extension: 'pdf',
      mtimeMs: 1
    }
  ]

  it('returns matching file nodes and rejects folders or missing files', () => {
    expect(findVaultFileNode(tree, 'BNP-Form.pdf')?.path).toBe('BNP-Form.pdf')
    expect(findVaultFileNode(tree, 'docs/report.md')?.path).toBe('docs/report.md')
    expect(findVaultFileNode(tree, 'docs/report.md:42')?.path).toBe('docs/report.md')
    expect(findVaultFileNode(tree, 'docs/report.md:10-20')?.path).toBe('docs/report.md')
    expect(findVaultFileNode(tree, 'docs/report.md:10:4')?.path).toBe('docs/report.md')
    expect(findVaultFileNode(tree, 'docs')).toBeNull()
    expect(findVaultFileNode(tree, 'missing.pdf')).toBeNull()
  })
})
