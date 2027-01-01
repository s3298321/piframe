/**
 * Standard Pi `settings.json` management for built-in extensions (`builtin:mcp`,
 * `builtin:codemode`, `builtin:tool-search`), extension enable/disable toggles
 * (100% compatible with `pi config`), and Codemode / Tool Search settings
 * (`codemode.mode`, `codemode.inlineBudget`, `defaultTools`).
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  DefaultResourceLoader,
  PackageSource,
  ResolvedPaths,
  SettingsManager
} from '@earendil-works/pi-coding-agent'
import type {
  PiBuiltinExtensionId,
  PiBuiltinExtensionStatus,
  PiCodemodeMode,
  PiCodemodeScopeSettings,
  PiCodemodeSettingsPatch,
  PiCodemodeSettingsState,
  PiExtensionOverrideState,
  PiPackageScope,
  PiSkillDescriptor,
  PiframeExtensionDescriptor
} from '../../shared/types'

const BUILTIN_PATH_PREFIX = 'builtin:'

export const PI_BUILTIN_EXTENSION_CATALOG: ReadonlyArray<{
  id: PiBuiltinExtensionId
  name: string
  description: string
  settingsTabId?: 'mcp' | 'codemode'
}> = [
  {
    id: 'mcp',
    name: 'MCP',
    description:
      'Connects Model Context Protocol servers from mcp.json (stdio and streamable HTTP) and provides /mcp.',
    settingsTabId: 'mcp'
  },
  {
    id: 'codemode',
    name: 'Codemode',
    description:
      'Runs sandboxed JavaScript scripts that compose tools, call MCP servers, and invoke decision or image models.',
    settingsTabId: 'codemode'
  },
  {
    id: 'tool-search',
    name: 'Tool Search',
    description:
      'Loads deferred MCP and extension tools on demand via tool_search without declaring them upfront.'
  },
  {
    id: 'awareness',
    name: 'Workspace Awareness',
    description:
      'Exposes read-only active file, active workspace, and navigation history tools (get_active_file, get_active_workspace, get_navigation_history) and /awareness.'
  },
  {
    id: 'navigation',
    name: 'Workspace Navigation',
    description:
      'Lets the agent list workspaces, open files, and switch left-ribbon workspaces (list_workspaces, open_file, open_workspace).'
  }
]

const VALID_BUILTIN_IDS = new Set<string>(PI_BUILTIN_EXTENSION_CATALOG.map((item) => item.id))

function stripPrefix(entry: string): string {
  return entry.startsWith('!') || entry.startsWith('+') || entry.startsWith('-')
    ? entry.slice(1)
    : entry
}

function toPosixPath(value: string): string {
  return value.split(path.sep).join('/')
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function normalizeExactPattern(pattern: string): string {
  const posix = toPosixPath(pattern.trim())
  return posix.startsWith('./') ? posix.slice(2) : posix
}

function evaluateBuiltinOverride(
  entries: readonly string[] | undefined,
  id: PiBuiltinExtensionId
): PiExtensionOverrideState {
  const target = `${BUILTIN_PATH_PREFIX}${id}`
  let state: PiExtensionOverrideState = 'inherit'
  for (const entry of entries ?? []) {
    if (stripPrefix(entry) !== target) continue
    if (entry.startsWith('-') || entry.startsWith('!')) {
      state = 'disabled'
    } else {
      state = 'enabled'
    }
  }
  return state
}

function detectReplacedBuiltins(
  resourceLoader: DefaultResourceLoader | null
): Map<PiBuiltinExtensionId, string> {
  const replaced = new Map<PiBuiltinExtensionId, string>()
  const warnings = resourceLoader?.getExtensions().warnings ?? []
  const pattern = /^Extension (.+?) registers .+, so built-in extension `([^`]+)` was not loaded\./u
  for (const warn of warnings) {
    const match = pattern.exec(warn.warning)
    if (!match) continue
    const replacerPath = match[1]
    const builtinName = match[2]
    if (replacerPath && builtinName && VALID_BUILTIN_IDS.has(builtinName)) {
      replaced.set(builtinName as PiBuiltinExtensionId, replacerPath)
    }
  }
  return replaced
}

/** Lists status of Pi's built-in extensions matching `pi config` semantics. */
export function listBuiltinExtensions(
  settingsManager: SettingsManager,
  resourceLoader: DefaultResourceLoader | null
): PiBuiltinExtensionStatus[] {
  const globalEntries = settingsManager.getGlobalSettings().extensions ?? []
  const projectEntries = settingsManager.isProjectTrusted()
    ? (settingsManager.getProjectSettings().extensions ?? [])
    : []
  const replaced = detectReplacedBuiltins(resourceLoader)

  return PI_BUILTIN_EXTENSION_CATALOG.map((item) => {
    const globalState = evaluateBuiltinOverride(globalEntries, item.id)
    const globalEnabled = globalState !== 'disabled'
    const projectOverride = evaluateBuiltinOverride(projectEntries, item.id)
    const effectiveEnabled =
      projectOverride === 'inherit' ? globalEnabled : projectOverride === 'enabled'
    const replacedBy = replaced.get(item.id)

    return {
      id: item.id,
      name: item.name,
      description: item.description,
      globalEnabled,
      projectOverride,
      effectiveEnabled,
      ...(replacedBy ? { replacedBy } : {}),
      ...(item.settingsTabId ? { settingsTabId: item.settingsTabId } : {})
    }
  })
}

/** Updates global or trusted project `extensions` setting for a built-in extension. */
export async function setBuiltinExtensionState(
  settingsManager: SettingsManager,
  id: PiBuiltinExtensionId,
  scope: PiPackageScope,
  state: PiExtensionOverrideState
): Promise<void> {
  if (!VALID_BUILTIN_IDS.has(id)) {
    throw new Error(`Unknown built-in extension "${id}".`)
  }
  if (scope === 'project' && !settingsManager.isProjectTrusted()) {
    throw new Error('Trust this project’s .pi/ folder before editing project extension settings.')
  }

  const target = `${BUILTIN_PATH_PREFIX}${id}`
  const current =
    scope === 'project'
      ? [...(settingsManager.getProjectSettings().extensions ?? [])]
      : [...(settingsManager.getGlobalSettings().extensions ?? [])]

  const updated = current.filter((entry) => stripPrefix(entry) !== target)

  if (scope === 'user') {
    if (state === 'disabled') {
      updated.push(`-${target}`)
    }
    settingsManager.setExtensionPaths(updated)
  } else {
    if (state === 'disabled') {
      updated.push(`-${target}`)
    } else if (state === 'enabled') {
      updated.push(`+${target}`)
    }
    settingsManager.setProjectExtensionPaths(updated)
  }

  await settingsManager.flush()
}

/**
 * Enables or disables a discovered non-builtin extension (package-provided or top-level loose)
 * using the exact `settings.json` format written by `pi config`.
 */
export async function setExtensionEnabled(options: {
  settingsManager: SettingsManager
  descriptor: PiframeExtensionDescriptor
  resolvedPaths: ResolvedPaths | null
  cwd: string
  agentDir: string
  enabled: boolean
}): Promise<void> {
  const { settingsManager, descriptor, resolvedPaths, cwd, agentDir, enabled } = options
  const scope = descriptor.scope
  if (scope === 'project' && !settingsManager.isProjectTrusted()) {
    throw new Error('Trust this project’s .pi/ folder before editing project extension settings.')
  }

  const targetRoot = safeRealpath(descriptor.rootDir)
  const targetSource = existsSync(descriptor.source) ? safeRealpath(descriptor.source) : null
  const knownPaths = new Set((descriptor.piResourcePaths ?? []).map(safeRealpath))

  const matched = (resolvedPaths?.extensions ?? []).filter((res) => {
    const resScope: PiPackageScope = res.metadata.scope === 'project' ? 'project' : 'user'
    if (resScope !== scope) return false
    if (res.path.startsWith(BUILTIN_PATH_PREFIX)) return false
    const realResPath = safeRealpath(res.path)
    if (knownPaths.size > 0 && knownPaths.has(realResPath)) return true
    if (targetSource && realResPath === targetSource) return true
    const rel = path.relative(targetRoot, realResPath)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  })

  const packageResources = matched.filter((res) => res.metadata.origin === 'package')
  const topLevelResources = matched.filter((res) => res.metadata.origin !== 'package')

  if (packageResources.length > 0) {
    const currentSettings =
      scope === 'project'
        ? settingsManager.getProjectSettings()
        : settingsManager.getGlobalSettings()
    const packages: PackageSource[] = [...(currentSettings.packages ?? [])]

    const byPackageSource = new Map<string, typeof packageResources>()
    for (const res of packageResources) {
      const list = byPackageSource.get(res.metadata.source) ?? []
      list.push(res)
      byPackageSource.set(res.metadata.source, list)
    }

    for (const [pkgSource, resources] of byPackageSource.entries()) {
      const pkgIndex = packages.findIndex(
        (pkg) => (typeof pkg === 'string' ? pkg : pkg.source) === pkgSource
      )
      if (pkgIndex === -1) continue

      const existing = packages[pkgIndex]!
      const pkgObj = typeof existing === 'string' ? { source: existing } : { ...existing }
      const currentEntries = [...(pkgObj.extensions ?? [])]
      const patterns = resources.map((res) => {
        const baseDir = res.metadata.baseDir ?? path.dirname(res.path)
        return normalizeExactPattern(path.relative(baseDir, res.path))
      })
      const patternSet = new Set(patterns)

      const updatedEntries = currentEntries.filter(
        (entry) => !patternSet.has(normalizeExactPattern(stripPrefix(entry)))
      )

      const hasExplicitIncludes = updatedEntries.some(
        (entry) => !entry.startsWith('!') && !entry.startsWith('+') && !entry.startsWith('-')
      )
      const hasGlobExcludes = updatedEntries.some((entry) => entry.startsWith('!'))

      for (const pattern of patterns) {
        if (!enabled) {
          updatedEntries.push(`-${pattern}`)
        } else if (hasExplicitIncludes || hasGlobExcludes) {
          updatedEntries.push(`+${pattern}`)
        }
      }

      if (updatedEntries.length > 0) {
        pkgObj.extensions = updatedEntries
      } else {
        delete pkgObj.extensions
      }

      const hasFilters =
        pkgObj.extensions !== undefined ||
        pkgObj.skills !== undefined ||
        pkgObj.prompts !== undefined ||
        pkgObj.themes !== undefined
      packages[pkgIndex] = hasFilters ? pkgObj : pkgObj.source
    }

    if (scope === 'project') {
      settingsManager.setProjectPackages(packages)
    } else {
      settingsManager.setPackages(packages)
    }
    await settingsManager.flush()
    return
  }

  // Top-level loose extension in `<agentDir>/extensions/` or `<project>/.pi/extensions/`
  const baseDir = scope === 'project' ? path.join(cwd, '.pi') : agentDir
  const patterns: string[] = []
  if (topLevelResources.length > 0) {
    for (const res of topLevelResources) {
      const resBase = res.metadata.baseDir ?? baseDir
      patterns.push(normalizeExactPattern(path.relative(resBase, res.path)))
    }
  } else if (existsSync(descriptor.source)) {
    patterns.push(normalizeExactPattern(path.relative(baseDir, descriptor.source)))
  }

  if (patterns.length === 0) {
    throw new Error(`Could not resolve settings path for extension "${descriptor.name}".`)
  }

  const currentEntries =
    scope === 'project'
      ? [...(settingsManager.getProjectSettings().extensions ?? [])]
      : [...(settingsManager.getGlobalSettings().extensions ?? [])]
  const patternSet = new Set(patterns)

  const updatedEntries = currentEntries.filter(
    (entry) => !patternSet.has(normalizeExactPattern(stripPrefix(entry)))
  )
  const hasGlobExcludes = updatedEntries.some((entry) => entry.startsWith('!'))

  for (const pattern of patterns) {
    if (!enabled) {
      updatedEntries.push(`-${pattern}`)
    } else if (hasGlobExcludes) {
      updatedEntries.push(`+${pattern}`)
    }
  }

  if (scope === 'project') {
    settingsManager.setProjectExtensionPaths(updatedEntries)
  } else {
    settingsManager.setExtensionPaths(updatedEntries)
  }
  await settingsManager.flush()
}

// =============================================================================
// Skills Discovery & Enablement (`packages[].skills` & top-level `skills`)
// =============================================================================

interface ParsedSkillMeta {
  name: string
  description: string
  disableModelInvocation: boolean
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n')
  }
  return trimmed
}

function parseSkillFrontmatter(filePath: string): ParsedSkillMeta | null {
  if (!existsSync(filePath)) return null
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  const fields: Record<string, string> = {}
  if (match) {
    const lines = match[1]!.split(/\r?\n/u)
    let currentKey: string | null = null
    let blockLines: string[] = []

    const flushBlock = (): void => {
      if (currentKey && blockLines.length > 0) {
        fields[currentKey] = blockLines.join(' ').trim()
      }
      currentKey = null
      blockLines = []
    }

    for (const line of lines) {
      if (currentKey && (/^\s+/u.test(line) || line.trim() === '')) {
        if (line.trim()) blockLines.push(line.trim())
        continue
      }
      flushBlock()
      const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/u.exec(line)
      if (!kv) continue
      const key = kv[1]!
      const val = kv[2]!.trim()
      if (val === '|' || val === '>' || val === '|-' || val === '>-') {
        currentKey = key
        blockLines = []
      } else {
        fields[key] = unquoteYamlScalar(val)
      }
    }
    flushBlock()
  }

  const baseName = path.basename(filePath)
  const isDeclaredSkill = baseName === 'SKILL.md'
  const description = (fields.description ?? '').trim()
  if (!isDeclaredSkill && !description) return null
  const fallbackName = isDeclaredSkill
    ? path.basename(path.dirname(filePath))
    : path.basename(filePath, path.extname(filePath))
  const name = (fields.name ?? '').trim() || fallbackName
  const disableModelInvocation = fields['disable-model-invocation'] === 'true'
  return { name, description, disableModelInvocation }
}

/**
 * Lists all discovered Pi skills (both enabled and disabled) from `DefaultPackageManager.resolve()`
 * so `Settings → Extensions` can display and toggle skills using standard `settings.json` filters.
 */
export function listDiscoveredSkills(
  resolvedPaths: ResolvedPaths | null,
  projectTrusted: boolean
): PiSkillDescriptor[] {
  const byKey = new Map<string, PiSkillDescriptor>()

  for (const res of resolvedPaths?.skills ?? []) {
    const scope: PiPackageScope = res.metadata.scope === 'project' ? 'project' : 'user'
    if (scope === 'project' && !projectTrusted) continue
    if (!existsSync(res.path)) continue

    let targetFile = res.path
    try {
      const stat = existsSync(targetFile) ? path.extname(targetFile) : ''
      if (!stat && existsSync(path.join(targetFile, 'SKILL.md'))) {
        targetFile = path.join(targetFile, 'SKILL.md')
      }
    } catch {
      continue
    }

    const meta = parseSkillFrontmatter(targetFile)
    if (!meta) continue

    const realPath = safeRealpath(targetFile)
    const key = `${scope}:${realPath}`
    const origin: 'package' | 'top-level' =
      res.metadata.origin === 'package' ? 'package' : 'top-level'
    const packageSource = origin === 'package' ? res.metadata.source : undefined

    const existing = byKey.get(key)
    if (existing) {
      if (res.enabled) existing.enabled = true
      continue
    }

    byKey.set(key, {
      id: key,
      name: meta.name,
      description: meta.description,
      filePath: realPath,
      baseDir: path.dirname(realPath),
      scope,
      origin,
      ...(packageSource ? { packageSource } : {}),
      enabled: res.enabled,
      disableModelInvocation: meta.disableModelInvocation
    })
  }

  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Enables or disables a discovered Pi skill (package-provided or top-level loose)
 * using the exact `settings.json` format written by `pi config`.
 */
export async function setSkillEnabled(options: {
  settingsManager: SettingsManager
  filePath: string
  scope: PiPackageScope
  resolvedPaths: ResolvedPaths | null
  cwd: string
  agentDir: string
  enabled: boolean
}): Promise<void> {
  const { settingsManager, filePath, scope, resolvedPaths, cwd, agentDir, enabled } = options
  if (scope === 'project' && !settingsManager.isProjectTrusted()) {
    throw new Error('Trust this project’s .pi/ folder before editing project skill settings.')
  }

  const targetReal = safeRealpath(filePath)
  const matched = (resolvedPaths?.skills ?? []).filter((res) => {
    const resScope: PiPackageScope = res.metadata.scope === 'project' ? 'project' : 'user'
    if (resScope !== scope) return false
    const candidate =
      existsSync(path.join(res.path, 'SKILL.md')) && !res.path.endsWith('.md')
        ? path.join(res.path, 'SKILL.md')
        : res.path
    return safeRealpath(candidate) === targetReal || safeRealpath(res.path) === targetReal
  })

  const packageResources = matched.filter((res) => res.metadata.origin === 'package')
  const topLevelResources = matched.filter((res) => res.metadata.origin !== 'package')

  if (packageResources.length > 0) {
    const currentSettings =
      scope === 'project'
        ? settingsManager.getProjectSettings()
        : settingsManager.getGlobalSettings()
    const packages: PackageSource[] = [...(currentSettings.packages ?? [])]

    const byPackageSource = new Map<string, typeof packageResources>()
    for (const res of packageResources) {
      const list = byPackageSource.get(res.metadata.source) ?? []
      list.push(res)
      byPackageSource.set(res.metadata.source, list)
    }

    for (const [pkgSource, resources] of byPackageSource.entries()) {
      const pkgIndex = packages.findIndex(
        (pkg) => (typeof pkg === 'string' ? pkg : pkg.source) === pkgSource
      )
      if (pkgIndex === -1) continue

      const existing = packages[pkgIndex]!
      const pkgObj = typeof existing === 'string' ? { source: existing } : { ...existing }
      const currentEntries = [...(pkgObj.skills ?? [])]
      const patterns = resources.map((res) => {
        const baseDir = res.metadata.baseDir ?? path.dirname(res.path)
        return normalizeExactPattern(path.relative(baseDir, res.path))
      })
      const patternSet = new Set(patterns)

      const updatedEntries = currentEntries.filter(
        (entry) => !patternSet.has(normalizeExactPattern(stripPrefix(entry)))
      )

      const hasExplicitIncludes = updatedEntries.some(
        (entry) => !entry.startsWith('!') && !entry.startsWith('+') && !entry.startsWith('-')
      )
      const hasGlobExcludes = updatedEntries.some((entry) => entry.startsWith('!'))

      for (const pattern of patterns) {
        if (!enabled) {
          updatedEntries.push(`-${pattern}`)
        } else if (hasExplicitIncludes || hasGlobExcludes) {
          updatedEntries.push(`+${pattern}`)
        }
      }

      if (updatedEntries.length > 0) {
        pkgObj.skills = updatedEntries
      } else {
        delete pkgObj.skills
      }

      const hasFilters =
        pkgObj.extensions !== undefined ||
        pkgObj.skills !== undefined ||
        pkgObj.prompts !== undefined ||
        pkgObj.themes !== undefined
      packages[pkgIndex] = hasFilters ? pkgObj : pkgObj.source
    }

    if (scope === 'project') {
      settingsManager.setProjectPackages(packages)
    } else {
      settingsManager.setPackages(packages)
    }
    await settingsManager.flush()
    return
  }

  const baseDir = scope === 'project' ? path.join(cwd, '.pi') : agentDir
  const patterns: string[] = []
  if (topLevelResources.length > 0) {
    for (const res of topLevelResources) {
      const resBase = res.metadata.baseDir ?? baseDir
      patterns.push(normalizeExactPattern(path.relative(resBase, res.path)))
    }
  } else if (existsSync(filePath)) {
    patterns.push(normalizeExactPattern(path.relative(baseDir, filePath)))
  }

  if (patterns.length === 0) {
    throw new Error(`Could not resolve settings path for skill "${filePath}".`)
  }

  const currentEntries =
    scope === 'project'
      ? [...(settingsManager.getProjectSettings().skills ?? [])]
      : [...(settingsManager.getGlobalSettings().skills ?? [])]
  const patternSet = new Set(patterns)

  const updatedEntries = currentEntries.filter(
    (entry) => !patternSet.has(normalizeExactPattern(stripPrefix(entry)))
  )
  const hasGlobExcludes = updatedEntries.some((entry) => entry.startsWith('!'))

  for (const pattern of patterns) {
    if (!enabled) {
      updatedEntries.push(`-${pattern}`)
    } else if (hasGlobExcludes) {
      updatedEntries.push(`+${pattern}`)
    }
  }

  if (scope === 'project') {
    settingsManager.setProjectSkillPaths(updatedEntries)
  } else {
    settingsManager.setSkillPaths(updatedEntries)
  }
  await settingsManager.flush()
}

// =============================================================================
// Codemode & Tool Search Settings (`codemode`, `defaultTools`)
// =============================================================================

function readToolModifierState(
  defaultTools: readonly string[] | undefined,
  toolName: string
): boolean | null {
  if (!defaultTools || defaultTools.length === 0) return null
  let state: boolean | null = null
  const hasPlainEntries = defaultTools.some(
    (entry) => !entry.startsWith('+') && !entry.startsWith('-')
  )
  if (hasPlainEntries) {
    state = defaultTools.includes(toolName)
  }
  for (const entry of defaultTools) {
    if (entry === `+${toolName}`) state = true
    else if (entry === `-${toolName}`) state = false
  }
  return state
}

function readScopeCodemodeSettings(settings: {
  codemode?: { mode?: unknown; inlineBudget?: unknown }
  defaultTools?: string[]
}): PiCodemodeScopeSettings {
  const mode: PiCodemodeMode | undefined =
    settings.codemode?.mode === 'on' || settings.codemode?.mode === 'only'
      ? settings.codemode.mode
      : undefined
  const rawBudget = settings.codemode?.inlineBudget
  const inlineBudget =
    typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget >= 0
      ? Math.floor(rawBudget)
      : undefined
  return {
    ...(mode ? { mode } : {}),
    ...(inlineBudget !== undefined ? { inlineBudget } : {}),
    defaultActiveCodemode: readToolModifierState(settings.defaultTools, 'codemode'),
    defaultActiveToolSearch: readToolModifierState(settings.defaultTools, 'tool_search')
  }
}

/** Reads global, project, and effective Codemode & Tool Search settings from `SettingsManager`. */
export function getCodemodeSettings(
  settingsManager: SettingsManager,
  hasProject: boolean
): PiCodemodeSettingsState {
  const projectTrusted = hasProject && settingsManager.isProjectTrusted()
  const globalRaw = settingsManager.getGlobalSettings()
  const projectRaw = projectTrusted ? settingsManager.getProjectSettings() : {}
  const effectiveRaw = settingsManager.getSettings()
  const resolvedDefaultTools = settingsManager.getDefaultTools() ?? ['read', 'bash', 'edit', 'write']

  const effectiveMode: PiCodemodeMode = effectiveRaw.codemode?.mode === 'only' ? 'only' : 'on'
  const rawBudget = effectiveRaw.codemode?.inlineBudget
  const effectiveBudget =
    typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget >= 0
      ? Math.floor(rawBudget)
      : 0

  return {
    hasProject,
    projectTrusted,
    global: readScopeCodemodeSettings(globalRaw),
    project: readScopeCodemodeSettings(projectRaw),
    effective: {
      mode: effectiveMode,
      inlineBudget: effectiveBudget,
      defaultActiveCodemode: resolvedDefaultTools.includes('codemode'),
      defaultActiveToolSearch: resolvedDefaultTools.includes('tool_search'),
      defaultToolsConfigured: resolvedDefaultTools
    }
  }
}

function updateToolInDefaultTools(
  existing: readonly string[] | undefined,
  toolName: string,
  desired: boolean | null
): string[] | undefined {
  const list = [...(existing ?? [])]
  const hasPlainEntries = list.some((entry) => !entry.startsWith('+') && !entry.startsWith('-'))

  const filtered = list.filter(
    (entry) => entry !== `+${toolName}` && entry !== `-${toolName}` && entry !== toolName
  )

  if (desired === true) {
    filtered.push(hasPlainEntries ? toolName : `+${toolName}`)
  } else if (desired === false) {
    if (!hasPlainEntries) {
      filtered.push(`-${toolName}`)
    }
  }

  return filtered.length > 0 ? filtered : undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function editJsonFilePreservingFormat(
  filePath: string,
  mutate: (parsed: Record<string, unknown>) => void
): void {
  const raw = existsSync(filePath) ? readFileSync(filePath, 'utf8') : undefined
  const clean = raw?.replace(/^\uFEFF/u, '')
  let parsed: Record<string, unknown> = {}
  if (clean && clean.trim().length > 0) {
    const loaded = JSON.parse(clean) as unknown
    if (!isPlainRecord(loaded)) {
      throw new Error(`${filePath}: expected a JSON object.`)
    }
    parsed = loaded
  }

  mutate(parsed)

  const indent = (clean && /^([ \t]+)\S/m.exec(clean)?.[1]) || '  '
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(parsed, null, indent)}\n`, 'utf8')
}

/**
 * Updates `codemode.mode`, `codemode.inlineBudget`, and/or `defaultTools` (`+codemode`,
 * `+tool_search`) in `~/.pi/agent/settings.json` or trusted `<project>/.pi/settings.json`
 * while preserving formatting and all unrelated keys.
 */
export async function updateCodemodeSettings(options: {
  settingsManager: SettingsManager
  agentDir: string
  projectPath: string | null
  scope: PiPackageScope
  patch: PiCodemodeSettingsPatch
}): Promise<PiCodemodeSettingsState> {
  const { settingsManager, agentDir, projectPath, scope, patch } = options
  if (scope === 'project') {
    if (!projectPath) {
      throw new Error('No project is currently open.')
    }
    if (!settingsManager.isProjectTrusted()) {
      throw new Error('Trust this project’s .pi/ folder before editing project settings.')
    }
  }

  const targetPath =
    scope === 'project' ? path.join(projectPath!, '.pi', 'settings.json') : path.join(agentDir, 'settings.json')

  editJsonFilePreservingFormat(targetPath, (parsed) => {
    if (patch.mode !== undefined || patch.inlineBudget !== undefined) {
      const codemode: Record<string, unknown> = isPlainRecord(parsed.codemode)
        ? { ...parsed.codemode }
        : {}

      if (patch.mode !== undefined) {
        if (patch.mode === null) {
          delete codemode.mode
        } else if (patch.mode === 'on' || patch.mode === 'only') {
          codemode.mode = patch.mode
        } else {
          throw new Error(`Invalid codemode.mode "${String(patch.mode)}".`)
        }
      }

      if (patch.inlineBudget !== undefined) {
        if (patch.inlineBudget === null) {
          delete codemode.inlineBudget
        } else {
          if (
            typeof patch.inlineBudget !== 'number' ||
            !Number.isInteger(patch.inlineBudget) ||
            patch.inlineBudget < 0
          ) {
            throw new Error('codemode.inlineBudget must be a non-negative integer.')
          }
          codemode.inlineBudget = patch.inlineBudget
        }
      }

      if (Object.keys(codemode).length > 0) {
        parsed.codemode = codemode
      } else {
        delete parsed.codemode
      }
    }

    if (
      patch.defaultActiveCodemode !== undefined ||
      patch.defaultActiveToolSearch !== undefined
    ) {
      let defaultTools = Array.isArray(parsed.defaultTools)
        ? parsed.defaultTools.filter((item): item is string => typeof item === 'string')
        : undefined

      if (patch.defaultActiveCodemode !== undefined) {
        defaultTools = updateToolInDefaultTools(
          defaultTools,
          'codemode',
          patch.defaultActiveCodemode
        )
      }
      if (patch.defaultActiveToolSearch !== undefined) {
        defaultTools = updateToolInDefaultTools(
          defaultTools,
          'tool_search',
          patch.defaultActiveToolSearch
        )
      }

      if (defaultTools && defaultTools.length > 0) {
        parsed.defaultTools = defaultTools
      } else {
        delete parsed.defaultTools
      }
    }
  })

  await settingsManager.reload()
  return getCodemodeSettings(settingsManager, Boolean(projectPath))
}
