import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProjectTreeNode, ProjectWatchEvent } from '../../src/shared/types'
import { applyGitignoreToTree, parseGitignore } from '../../src/main/project/gitignore'
import { ProjectManager } from '../../src/main/project/manager'
import type { ProjectFileLayer } from '../../src/main/project/file-layer'

function fileNode(relPath: string, extra?: Partial<ProjectTreeNode>): ProjectTreeNode {
  const name = path.posix.basename(relPath)
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
  return {
    path: relPath,
    name,
    kind: 'file',
    extension,
    ...extra
  }
}

function folderNode(
  relPath: string,
  children: ProjectTreeNode[] = [],
  extra?: Partial<ProjectTreeNode>
): ProjectTreeNode {
  return {
    path: relPath,
    name: path.posix.basename(relPath),
    kind: 'folder',
    extension: '',
    children,
    ...extra
  }
}

function findNode(nodes: ProjectTreeNode[], relPath: string): ProjectTreeNode | undefined {
  for (const node of nodes) {
    if (node.path === relPath) return node
    if (node.children) {
      const found = findNode(node.children, relPath)
      if (found) return found
    }
  }
  return undefined
}

describe('parseGitignore', () => {
  it('ignores blank lines and comments while preserving escaped # and !', () => {
    const rules = parseGitignore(
      ['', '   ', '# comment', '  # not a comment if leading space? wait: # only at col 0', '\\#hashfile', '\\!bangfile'].join(
        '\n'
      )
    )
    expect(rules.some((r) => r.match('#hashfile', '#hashfile'))).toBe(true)
    expect(rules.some((r) => r.match('!bangfile', '!bangfile') && !r.negated)).toBe(true)
    expect(rules.some((r) => r.match('# comment', '# comment'))).toBe(false)
  })

  it('strips unescaped trailing spaces while preserving escaped trailing spaces', () => {
    const rules = parseGitignore('foo   \nbar\\ \n')
    expect(rules).toHaveLength(2)
    expect(rules[0]!.match('foo', 'foo')).toBe(true)
    expect(rules[0]!.match('foo   ', 'foo   ')).toBe(false)
    expect(rules[1]!.match('bar ', 'bar ')).toBe(true)
    expect(rules[1]!.match('bar', 'bar')).toBe(false)
  })

  it('handles CRLF line endings and leading UTF-8 BOM', () => {
    const rules = parseGitignore('\uFEFF# comment\r\nnode_modules/\r\n*.log\r\n')
    expect(rules).toHaveLength(2)
    expect(rules[0]!.directoryOnly).toBe(true)
    expect(rules[0]!.match('node_modules', 'node_modules')).toBe(true)
    expect(rules[1]!.match('debug.log', 'debug.log')).toBe(true)
  })

  it('handles regex metacharacters and malformed unclosed brackets without throwing', () => {
    const rules = parseGitignore('file(1)+[a-z].log\na$b^c{2}.txt\n[unclosed.txt\n')
    expect(rules).toHaveLength(3)
    expect(rules[0]!.match('file(1)+b.log', 'file(1)+b.log')).toBe(true)
    expect(rules[0]!.match('file(1)+9.log', 'file(1)+9.log')).toBe(false)
    expect(rules[1]!.match('a$b^c{2}.txt', 'a$b^c{2}.txt')).toBe(true)
    expect(rules[2]!.match('[unclosed.txt', '[unclosed.txt')).toBe(true)
  })

  it('treats backslash escapes inside character classes literally instead of JS regex shorthands', () => {
    const rules = parseGitignore('file[\\d].txt\nword[\\w].txt\ndash[a\\-z].txt\n')
    expect(rules).toHaveLength(3)
    expect(rules[0]!.match('filed.txt', 'filed.txt')).toBe(true)
    expect(rules[0]!.match('file5.txt', 'file5.txt')).toBe(false)
    expect(rules[1]!.match('filew.txt', 'filew.txt')).toBe(false)
    expect(rules[1]!.match('wordw.txt', 'wordw.txt')).toBe(true)
    expect(rules[1]!.match('worda.txt', 'worda.txt')).toBe(false)
    expect(rules[2]!.match('dash-.txt', 'dash-.txt')).toBe(true)
    expect(rules[2]!.match('dashm.txt', 'dashm.txt')).toBe(false)
  })

  it('matches unanchored, anchored, directory-only, character class, ?, and ** patterns', () => {
    const rules = parseGitignore(
      [
        '*.log',
        '/build',
        'docs/drafts',
        'dist/',
        'temp-?.txt',
        'img-[0-9].png',
        'no-[!a-z].txt',
        '**/cache',
        'logs/**',
        'a/**/b',
        '**'
      ].join('\n')
    )

    // *.log (unanchored)
    expect(rules[0]!.anchored).toBe(false)
    expect(rules[0]!.match('sub/app.log', 'app.log')).toBe(true)

    // /build (anchored to root)
    expect(rules[1]!.anchored).toBe(true)
    expect(rules[1]!.match('build', 'build')).toBe(true)
    expect(rules[1]!.match('sub/build', 'build')).toBe(false)

    // docs/drafts (anchored because internal slash)
    expect(rules[2]!.anchored).toBe(true)
    expect(rules[2]!.match('docs/drafts', 'drafts')).toBe(true)
    expect(rules[2]!.match('other/docs/drafts', 'drafts')).toBe(false)

    // dist/ (directory-only)
    expect(rules[3]!.directoryOnly).toBe(true)
    expect(rules[3]!.match('sub/dist', 'dist')).toBe(true)

    // temp-?.txt
    expect(rules[4]!.match('temp-1.txt', 'temp-1.txt')).toBe(true)
    expect(rules[4]!.match('temp-12.txt', 'temp-12.txt')).toBe(false)

    // img-[0-9].png & no-[!a-z].txt
    expect(rules[5]!.match('img-5.png', 'img-5.png')).toBe(true)
    expect(rules[5]!.match('img-a.png', 'img-a.png')).toBe(false)
    expect(rules[6]!.match('no-1.txt', 'no-1.txt')).toBe(true)
    expect(rules[6]!.match('no-c.txt', 'no-c.txt')).toBe(false)

    // **/cache
    expect(rules[7]!.match('cache', 'cache')).toBe(true)
    expect(rules[7]!.match('x/y/cache', 'cache')).toBe(true)

    // logs/**
    expect(rules[8]!.match('logs/a.txt', 'a.txt')).toBe(true)
    expect(rules[8]!.match('logs/nested/b.txt', 'b.txt')).toBe(true)
    expect(rules[8]!.match('logs', 'logs')).toBe(false)

    // a/**/b
    expect(rules[9]!.match('a/b', 'b')).toBe(true)
    expect(rules[9]!.match('a/x/y/b', 'b')).toBe(true)
    expect(rules[9]!.match('z/a/b', 'b')).toBe(false)

    // **
    expect(rules[10]!.match('anything/at/all.md', 'all.md')).toBe(true)
  })
})

describe('applyGitignoreToTree', () => {
  let vaultDir: string
  let outsideDir: string

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(tmpdir(), 'piframe-gitignore-vault-'))
    outsideDir = mkdtempSync(path.join(tmpdir(), 'piframe-gitignore-outside-'))
  })

  afterEach(() => {
    rmSync(vaultDir, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
  })

  it('marks ignored files, ignored folders, and descendants without requiring a .git directory', () => {
    writeFileSync(path.join(vaultDir, '.gitignore'), 'node_modules/\n*.log\n/dist\n', 'utf8')

    const tree: ProjectTreeNode[] = [
      folderNode('node_modules', [
        folderNode('node_modules/pkg', [fileNode('node_modules/pkg/index.js')])
      ]),
      folderNode('src', [
        fileNode('src/dist'),
        fileNode('src/app.ts'),
        fileNode('src/debug.log')
      ]),
      fileNode('.gitignore'),
      fileNode('dist'),
      fileNode('package.json')
    ]

    const annotated = applyGitignoreToTree(vaultDir, tree)

    expect(findNode(annotated, 'node_modules')?.ignored).toBe(true)
    expect(findNode(annotated, 'node_modules/pkg')?.ignored).toBe(true)
    expect(findNode(annotated, 'node_modules/pkg/index.js')?.ignored).toBe(true)
    expect(findNode(annotated, 'src/debug.log')?.ignored).toBe(true)
    expect(findNode(annotated, 'dist')?.ignored).toBe(true)

    // Non-ignored nodes omit `ignored`
    expect(findNode(annotated, 'src')?.ignored).toBeUndefined()
    expect(findNode(annotated, 'src/app.ts')?.ignored).toBeUndefined()
    expect(findNode(annotated, 'src/dist')?.ignored).toBeUndefined()
    expect(findNode(annotated, '.gitignore')?.ignored).toBeUndefined()
    expect(findNode(annotated, 'package.json')?.ignored).toBeUndefined()
  })

  it('applies ! negation in non-ignored dirs but never un-ignores children of an ignored folder', () => {
    mkdirSync(path.join(vaultDir, 'build'), { recursive: true })
    writeFileSync(
      path.join(vaultDir, '.gitignore'),
      '*.txt\n!keep.txt\nbuild/\n!build/keep.txt\n',
      'utf8'
    )
    writeFileSync(path.join(vaultDir, 'build/.gitignore'), '!keep.txt\n', 'utf8')

    const tree: ProjectTreeNode[] = [
      folderNode('build', [fileNode('build/.gitignore'), fileNode('build/keep.txt')]),
      fileNode('.gitignore'),
      fileNode('drop.txt'),
      fileNode('keep.txt')
    ]

    const annotated = applyGitignoreToTree(vaultDir, tree)
    expect(findNode(annotated, 'drop.txt')?.ignored).toBe(true)
    expect(findNode(annotated, 'keep.txt')?.ignored).toBeUndefined()
    expect(findNode(annotated, 'build')?.ignored).toBe(true)
    expect(findNode(annotated, 'build/keep.txt')?.ignored).toBe(true)
  })

  it('cascades nested .gitignore files scoped to their subtree without leaking to siblings', () => {
    mkdirSync(path.join(vaultDir, 'sub'), { recursive: true })
    mkdirSync(path.join(vaultDir, 'other'), { recursive: true })
    writeFileSync(path.join(vaultDir, '.gitignore'), '*.log\n', 'utf8')
    writeFileSync(path.join(vaultDir, 'sub/.gitignore'), '!special.log\nlocal-only.txt\n', 'utf8')

    const tree: ProjectTreeNode[] = [
      folderNode('other', [
        fileNode('other/special.log'),
        fileNode('other/local-only.txt')
      ]),
      folderNode('sub', [
        fileNode('sub/.gitignore'),
        fileNode('sub/special.log'),
        fileNode('sub/other.log'),
        fileNode('sub/local-only.txt')
      ]),
      fileNode('.gitignore')
    ]

    const annotated = applyGitignoreToTree(vaultDir, tree)
    expect(findNode(annotated, 'sub/special.log')?.ignored).toBeUndefined()
    expect(findNode(annotated, 'sub/other.log')?.ignored).toBe(true)
    expect(findNode(annotated, 'sub/local-only.txt')?.ignored).toBe(true)
    expect(findNode(annotated, 'other/special.log')?.ignored).toBe(true)
    expect(findNode(annotated, 'other/local-only.txt')?.ignored).toBeUndefined()
  })

  it('enforces directory-only trailing slash rules strictly on folders', () => {
    writeFileSync(path.join(vaultDir, '.gitignore'), 'cache/\n', 'utf8')

    const tree: ProjectTreeNode[] = [
      folderNode('sub', [folderNode('sub/cache', [fileNode('sub/cache/a.bin')])]),
      fileNode('.gitignore'),
      fileNode('cache')
    ]

    const annotated = applyGitignoreToTree(vaultDir, tree)
    expect(findNode(annotated, 'cache')?.ignored).toBeUndefined()
    expect(findNode(annotated, 'sub/cache')?.ignored).toBe(true)
    expect(findNode(annotated, 'sub/cache/a.bin')?.ignored).toBe(true)
  })

  it('skips symlink-escaping .gitignore files and directories named .gitignore safely', () => {
    const outsideGitignore = path.join(outsideDir, '.gitignore')
    writeFileSync(outsideGitignore, '*\n', 'utf8')
    symlinkSync(outsideGitignore, path.join(vaultDir, '.gitignore'))
    mkdirSync(path.join(vaultDir, 'weird/.gitignore'), { recursive: true })

    const tree: ProjectTreeNode[] = [
      folderNode('weird', [folderNode('weird/.gitignore', []), fileNode('weird/a.txt')]),
      fileNode('.gitignore'),
      fileNode('readme.md')
    ]

    const annotated = applyGitignoreToTree(vaultDir, tree)
    expect(findNode(annotated, 'readme.md')?.ignored).toBeUndefined()
    expect(findNode(annotated, 'weird/a.txt')?.ignored).toBeUndefined()
  })

  it('clears stale ignored flags when re-annotating an already-annotated tree', () => {
    writeFileSync(path.join(vaultDir, '.gitignore'), 'a.log\n', 'utf8')
    const tree: ProjectTreeNode[] = [
      fileNode('.gitignore'),
      fileNode('a.log', { ignored: true }),
      fileNode('b.log', { ignored: true })
    ]

    const annotated = applyGitignoreToTree(vaultDir, tree)
    expect(findNode(annotated, 'a.log')?.ignored).toBe(true)
    expect(findNode(annotated, 'b.log')?.ignored).toBeUndefined()
    expect('ignored' in findNode(annotated, 'b.log')!).toBe(false)
  })
})

describe('ProjectManager .gitignore integration', () => {
  let projectDir: string
  let homeDir: string
  let pm: ProjectManager

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-pm-gitignore-project-'))
    homeDir = mkdtempSync(path.join(tmpdir(), 'piframe-pm-gitignore-home-'))
    pm = new ProjectManager({ piframeHomeDir: homeDir })
    pm.open(projectDir)
  })

  afterEach(() => {
    pm.close()
    rmSync(projectDir, { recursive: true, force: true })
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('emits tree-changed immediately when saving root or nested .gitignore via writeText or writeBytes', () => {
    mkdirSync(path.join(projectDir, 'sub'), { recursive: true })
    writeFileSync(path.join(projectDir, 'app.log'), 'hello', 'utf8')
    writeFileSync(path.join(projectDir, 'sub/temp.tmp'), 'tmp', 'utf8')

    const events: ProjectWatchEvent[] = []
    const unsub = pm.onWatchEvent((event) => events.push(event))

    const res1 = pm.writeText('.gitignore', '*.log\n')
    expect(res1.status).toBe('ok')
    expect(events.some((e) => e.type === 'tree-changed')).toBe(true)
    expect(findNode(pm.getTree(), 'app.log')?.ignored).toBe(true)

    events.length = 0
    const res2 = pm.writeBytes('sub/.gitignore', Buffer.from('*.tmp\n', 'utf8'))
    expect(res2.status).toBe('ok')
    expect(events.some((e) => e.type === 'tree-changed')).toBe(true)
    expect(findNode(pm.getTree(), 'sub/temp.tmp')?.ignored).toBe(true)

    unsub()
  })

  it('evaluates .gitignore against logical filenames after fileLayer.transformTree', () => {
    writeFileSync(path.join(projectDir, '.gitignore'), '*.log\n', 'utf8')
    writeFileSync(path.join(projectDir, 'secret.log.pifenc'), 'ciphertext', 'utf8')
    writeFileSync(path.join(projectDir, 'notes.md.pifenc'), 'ciphertext', 'utf8')

    const mockLayer: ProjectFileLayer = {
      id: 'mock-layer',
      extensionId: 'mock-layer',
      label: 'Mock Layer',
      getStatus: () => ({ initialized: true, locked: false, protectedFileCount: 2 }),
      isMetadataPath: () => false,
      isProtectedPath: () => true,
      toLogicalPath: (diskRelPath) =>
        diskRelPath.endsWith('.pifenc') ? diskRelPath.slice(0, -'.pifenc'.length) : diskRelPath,
      transformTree: (_pp, nodes) =>
        nodes.map((node) =>
          node.name.endsWith('.pifenc')
            ? {
                ...node,
                path: node.path.slice(0, -'.pifenc'.length),
                name: node.name.slice(0, -'.pifenc'.length),
                extension: node.name.slice(0, -'.pifenc'.length).split('.').pop() ?? '',
                protected: true
              }
            : node
        )
    }

    pm.setFileLayer(mockLayer)
    const tree = pm.getTree()
    expect(findNode(tree, 'secret.log')?.ignored).toBe(true)
    expect(findNode(tree, 'notes.md')?.ignored).toBeUndefined()
  })
})

describe('file tree .gitignore CSS rules', () => {
  it('styles ignored rows dimmer than --muted in styles.css and removes .file-other rules', () => {
    const css = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    expect(css).not.toContain('.file-other')
    expect(css).toContain('.writing-tree-row.ignored .writing-tree-label-text')
    expect(css).toContain('.writing-tree-row.ignored .writing-tree-icon')
    expect(css).toContain('.writing-tree-row.ignored .writing-tree-badge')
    expect(css).toContain('color-mix(in srgb, var(--muted) 60%, transparent)')
    expect(css).toContain('.writing-search-row.ignored')
    expect(css).toContain('.writing-tree-row.ignored.current .writing-tree-label-text')
    expect(css).toContain('.writing-tree-row.ignored.multi-selected .writing-tree-label-text')
  })
})
