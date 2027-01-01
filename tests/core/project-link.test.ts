import { describe, expect, it } from 'vitest'
import { findProjectFileNode, resolveProjectFileHref } from '../../src/core/project-link'
import type { ProjectTreeNode } from '../../src/shared/types'

const PROJECT = '/Users/dev/my project'

describe('resolveProjectFileHref', () => {
  it('resolves project-relative paths including dot segments, encoded spaces, and fragments', () => {
    expect(resolveProjectFileHref('BNP-Form.pdf', PROJECT)).toBe('BNP-Form.pdf')
    expect(resolveProjectFileHref('./BNP-Form.pdf', PROJECT)).toBe('BNP-Form.pdf')
    expect(resolveProjectFileHref('docs/sub/../BNP-Form.pdf', PROJECT)).toBe('docs/BNP-Form.pdf')
    expect(resolveProjectFileHref('docs/My%20Form%20%231.pdf#page=2', PROJECT)).toBe('docs/My Form #1.pdf')
    expect(resolveProjectFileHref('src/app.ts#L10-L20', PROJECT)).toBe('src/app.ts')
    expect(resolveProjectFileHref('docs/notes.md?raw=1', PROJECT)).toBe('docs/notes.md')
    expect(resolveProjectFileHref('100% report.pdf', PROJECT)).toBe('100% report.pdf')
  })

  it('resolves absolute paths and file:// URLs strictly inside the project', () => {
    expect(resolveProjectFileHref('/Users/dev/my project/BNP-Form.pdf', PROJECT)).toBe('BNP-Form.pdf')
    expect(resolveProjectFileHref('/Users/dev/my%20project/docs/a.md#L12', PROJECT)).toBe('docs/a.md')
    expect(resolveProjectFileHref('file:///Users/dev/my%20project/BNP-Form.pdf', PROJECT)).toBe('BNP-Form.pdf')
    expect(resolveProjectFileHref('file://localhost/Users/dev/my%20project/docs/a.pdf#page=3', PROJECT)).toBe(
      'docs/a.pdf'
    )
    expect(resolveProjectFileHref('C:\\Users\\dev\\project\\docs\\a.pdf', 'C:\\Users\\dev\\project')).toBe(
      'docs/a.pdf'
    )
    expect(resolveProjectFileHref('file:///C:/Users/dev/project/BNP-Form.pdf', 'C:\\Users\\dev\\project')).toBe(
      'BNP-Form.pdf'
    )
  })

  it('resolves piframe-asset://project URLs and rejects other asset hosts', () => {
    expect(resolveProjectFileHref('piframe-asset://project/BNP-Form.pdf', PROJECT)).toBe('BNP-Form.pdf')
    expect(resolveProjectFileHref('piframe-asset://project/docs/My%20Doc.pdf?v=1', PROJECT)).toBe(
      'docs/My Doc.pdf'
    )
    expect(resolveProjectFileHref('piframe-asset://chat-media/img.png', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('piframe-asset://project/../secret.txt', PROJECT)).toBeNull()
  })

  it('rejects external URLs, fragments, project escapes, and paths outside the project', () => {
    expect(resolveProjectFileHref('https://example.com/BNP-Form.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('http://localhost:3000/BNP-Form.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('mailto:user@example.com', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('javascript:alert(1)', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('obsidian://open?file=BNP-Form.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('//example.com/BNP-Form.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('#section', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('?query=1', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('../outside.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('docs/../../outside.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('/etc/hosts', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('/Users/dev/my project-other/BNP-Form.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('/Users/dev/my project/../other/BNP-Form.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('/Users/dev/my project', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('file:///etc/hosts', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('file:///Users/dev/my%20project-other/BNP-Form.pdf', PROJECT)).toBeNull()
    expect(resolveProjectFileHref('file://remote-host/Users/dev/my%20project/BNP-Form.pdf', PROJECT)).toBeNull()
  })
})

describe('findProjectFileNode', () => {
  const tree: ProjectTreeNode[] = [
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
    expect(findProjectFileNode(tree, 'BNP-Form.pdf')?.path).toBe('BNP-Form.pdf')
    expect(findProjectFileNode(tree, 'docs/report.md')?.path).toBe('docs/report.md')
    expect(findProjectFileNode(tree, 'docs/report.md:42')?.path).toBe('docs/report.md')
    expect(findProjectFileNode(tree, 'docs/report.md:10-20')?.path).toBe('docs/report.md')
    expect(findProjectFileNode(tree, 'docs/report.md:10:4')?.path).toBe('docs/report.md')
    expect(findProjectFileNode(tree, 'docs')).toBeNull()
    expect(findProjectFileNode(tree, 'missing.pdf')).toBeNull()
  })
})
