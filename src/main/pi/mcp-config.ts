/**
 * Standard Pi `mcp.json` configuration loader, validator, and indent-preserving editor.
 *
 * 100% compatible with `@earendil-works/pi-coding-agent` (`~/.pi/agent/mcp.json` and
 * trusted `<project>/.pi/mcp.json`), including project override-only entries, exposure
 * aliases, `toolExposure` glob patterns, and `autoEnableCodemode`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  isMcpServerOverride,
  mcpNamespace,
  validateMcpServerConfig as validatePiMcpFields
} from '@earendil-works/pi-mcp'
import type {
  PiMcpExposure,
  PiMcpOAuthClientRegistration,
  PiMcpOAuthConfig,
  PiMcpProtocol,
  PiMcpServerConfigInput,
  PiMcpServerPatch,
  PiPackageScope
} from '../../shared/types'

export const MCP_EXPOSURES: readonly PiMcpExposure[] = [
  'codemode',
  'deferred',
  'direct',
  'hidden'
]
const EXPOSURE_SET = new Set<string>(MCP_EXPOSURES)
const EXPOSURE_ALIASES: Record<string, PiMcpExposure> = {
  'codemode-deferred': 'codemode'
}
const OVERRIDE_KEYS = ['enabled', 'exposure', 'toolExposure'] as const
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export interface RawMcpServerBase {
  enabled?: boolean
  exposure?: PiMcpExposure
  toolExposure?: Record<string, PiMcpExposure>
  description?: string
  timeout?: number
  protocol?: PiMcpProtocol
}

export interface RawMcpStdioConfig extends RawMcpServerBase {
  type?: 'stdio'
  command: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
}

export interface RawMcpHttpConfig extends RawMcpServerBase {
  type?: 'http' | 'streamable-http'
  url: string
  headers?: Record<string, string>
  auth?: { provider: string }
  oauth?: PiMcpOAuthConfig
}

export type RawMcpServerConfig = RawMcpStdioConfig | RawMcpHttpConfig

export interface LoadedMcpServerEntry {
  name: string
  scope: 'global' | 'project'
  source: string
  overridePath?: string
  config: RawMcpServerConfig
}

export interface LoadedMcpConfigResult {
  globalConfigPath: string
  projectConfigPath?: string
  servers: LoadedMcpServerEntry[]
  autoEnableCodemode: {
    global?: boolean
    project?: boolean
    effective: boolean
  }
  errors: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toolPatternRegExp(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${source}$`)
}

/** Matches Pi's `isClientMetadataDocumentCallback` rule. */
export function isClientMetadataDocumentCallback(callbackUrl: string | undefined): boolean {
  if (callbackUrl === undefined) return true
  const url = new URL(callbackUrl)
  return url.hostname !== '[::1]' && url.pathname === '/callback'
}

/** Computes effective exposure of one tool on a server (exact > first glob > server exposure). */
export function getMcpToolExposure(config: RawMcpServerConfig, toolName: string): PiMcpExposure {
  const overrides = config.toolExposure ?? {}
  const exact = overrides[toolName]
  if (exact !== undefined) return exact
  for (const [pattern, exposure] of Object.entries(overrides)) {
    if (pattern.includes('*') && toolPatternRegExp(pattern).test(toolName)) {
      return exposure
    }
  }
  return config.exposure ?? 'codemode'
}

function resolveExposureAlias(value: unknown): unknown {
  return typeof value === 'string' ? (EXPOSURE_ALIASES[value] ?? value) : value
}

function resolveExposureAliases(raw: Record<string, unknown>): Record<string, unknown> {
  const resolved: Record<string, unknown> = { ...raw }
  if (raw.exposure !== undefined) {
    resolved.exposure = resolveExposureAlias(raw.exposure)
  }
  if (isRecord(raw.toolExposure)) {
    resolved.toolExposure = Object.fromEntries(
      Object.entries(raw.toolExposure).map(([tool, entry]) => [tool, resolveExposureAlias(entry)])
    )
  }
  return resolved
}

function checkExposures(entry: Record<string, unknown>): string | undefined {
  const exposuresLabel = MCP_EXPOSURES.map((value) => `"${value}"`).join(', ')
  if (entry.exposure !== undefined && (typeof entry.exposure !== 'string' || !EXPOSURE_SET.has(entry.exposure))) {
    return `exposure must be one of ${exposuresLabel}`
  }
  if (entry.toolExposure !== undefined) {
    if (!isRecord(entry.toolExposure)) {
      return 'toolExposure must map tool names to exposures'
    }
    for (const [tool, value] of Object.entries(entry.toolExposure)) {
      if (typeof value !== 'string' || !EXPOSURE_SET.has(value)) {
        return `toolExposure "${tool}" must be one of ${exposuresLabel}`
      }
    }
  }
  return undefined
}

function checkAuth(auth: unknown, url: string): string | undefined {
  if (auth === undefined) return undefined
  if (!isRecord(auth) || typeof auth.provider !== 'string' || !auth.provider.trim()) {
    return 'auth.provider must be a provider name'
  }
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    return 'auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]'
  }
  return undefined
}

/** Validates a single `mcpServers` entry using Pi's exact validation rules. */
export function validatePiMcpServerEntry(
  name: string,
  raw: unknown
): RawMcpServerConfig | string {
  const normalized = isRecord(raw) ? resolveExposureAliases(raw) : raw
  const result = validatePiMcpFields(name, normalized, {
    checkMetadataDocumentCallback: (callbackUrl) =>
      isClientMetadataDocumentCallback(callbackUrl)
        ? undefined
        : 'oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback'
  })
  if (result.kind === 'invalid') {
    return result.error
  }
  const configRecord = result.config as unknown as Record<string, unknown>
  const error =
    checkExposures(configRecord) ??
    (result.kind === 'http'
      ? checkAuth(configRecord.auth, (result.config as { url: string }).url)
      : undefined)
  if (error) {
    return `server "${name}": ${error}`
  }
  return result.config as unknown as RawMcpServerConfig
}

function readConfigFile(
  filePath: string,
  scope: 'global' | 'project',
  state: {
    servers: Map<string, LoadedMcpServerEntry>
    errors: string[]
    autoEnableGlobal?: boolean
    autoEnableProject?: boolean
  }
): void {
  if (!existsSync(filePath)) return
  let parsed: unknown
  try {
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, '')
    parsed = JSON.parse(raw)
  } catch (error) {
    state.errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    state.errors.push(`${filePath}: expected an object with an "mcpServers" object`)
    return
  }

  if (typeof parsed.autoEnableCodemode === 'boolean') {
    if (scope === 'global') state.autoEnableGlobal = parsed.autoEnableCodemode
    else state.autoEnableProject = parsed.autoEnableCodemode
  } else if (parsed.autoEnableCodemode !== undefined) {
    state.errors.push(`${filePath}: autoEnableCodemode must be a boolean`)
  }

  const rawServers = isRecord(parsed.mcpServers) ? parsed.mcpServers : {}
  for (const [name, value] of Object.entries(rawServers)) {
    if (scope === 'project' && isRecord(value) && isMcpServerOverride(value)) {
      const base = state.servers.get(name)
      const extra = Object.keys(value).filter(
        (key) => !(OVERRIDE_KEYS as readonly string[]).includes(key)
      )
      if (!base) {
        state.errors.push(
          `${filePath}: server "${name}" needs "command" or "url", or a global server to override`
        )
      } else if (extra.length > 0) {
        state.errors.push(
          `${filePath}: server "${name}": an override can only set ${OVERRIDE_KEYS.join(', ')}`
        )
      } else {
        const merged = validatePiMcpServerEntry(name, { ...base.config, ...value })
        if (typeof merged === 'string') {
          state.errors.push(`${filePath}: ${merged}`)
        } else {
          state.servers.set(name, { ...base, config: merged, overridePath: filePath })
        }
      }
      continue
    }

    const validated = validatePiMcpServerEntry(name, value)
    if (typeof validated === 'string') {
      state.errors.push(`${filePath}: ${validated}`)
      continue
    }

    const clash = [...state.servers.keys()].find(
      (other) => other !== name && mcpNamespace(other) === mcpNamespace(name)
    )
    if (clash) {
      state.errors.push(`${filePath}: server "${name}" conflicts with "${clash}"`)
      continue
    }

    if (scope === 'project' && 'url' in validated && validated.auth) {
      state.errors.push(
        `${filePath}: server "${name}": auth is only allowed in the global mcp.json`
      )
      continue
    }

    state.servers.set(name, {
      name,
      scope,
      source: filePath,
      config: validated
    })
  }
}

/** Loads global and (when trusted) project-local `mcp.json` with exact Pi merge semantics. */
export function loadPiMcpConfig(options: {
  agentDir: string
  projectPath: string | null
  projectTrusted: boolean
}): LoadedMcpConfigResult {
  const globalConfigPath = path.join(options.agentDir, 'mcp.json')
  const projectConfigPath = options.projectPath
    ? path.join(options.projectPath, '.pi', 'mcp.json')
    : undefined

  const state: {
    servers: Map<string, LoadedMcpServerEntry>
    errors: string[]
    autoEnableGlobal?: boolean
    autoEnableProject?: boolean
  } = {
    servers: new Map(),
    errors: []
  }

  readConfigFile(globalConfigPath, 'global', state)
  if (projectConfigPath && options.projectTrusted) {
    readConfigFile(projectConfigPath, 'project', state)
  }

  const effectiveAutoEnable =
    state.autoEnableProject !== undefined
      ? state.autoEnableProject
      : state.autoEnableGlobal !== undefined
        ? state.autoEnableGlobal
        : true

  return {
    globalConfigPath,
    ...(projectConfigPath ? { projectConfigPath } : {}),
    servers: [...state.servers.values()],
    autoEnableCodemode: {
      ...(state.autoEnableGlobal !== undefined ? { global: state.autoEnableGlobal } : {}),
      ...(state.autoEnableProject !== undefined ? { project: state.autoEnableProject } : {}),
      effective: effectiveAutoEnable
    },
    errors: state.errors
  }
}

export function rawConfigToInput(config: RawMcpServerConfig): PiMcpServerConfigInput {
  const base = {
    ...(config.enabled !== undefined ? { enabled: config.enabled } : {}),
    ...(config.exposure ? { exposure: config.exposure } : {}),
    ...(config.toolExposure && Object.keys(config.toolExposure).length > 0
      ? { toolExposure: { ...config.toolExposure } }
      : {}),
    ...(config.description ? { description: config.description } : {}),
    ...(config.timeout !== undefined ? { timeout: config.timeout } : {}),
    ...(config.protocol ? { protocol: config.protocol } : {})
  }

  if ('url' in config) {
    return {
      transport: 'http',
      url: config.url,
      ...(config.headers && Object.keys(config.headers).length > 0
        ? { headers: { ...config.headers } }
        : {}),
      ...(config.auth?.provider ? { authProvider: config.auth.provider } : {}),
      ...(config.oauth ? { oauth: { ...config.oauth } } : {}),
      ...base
    }
  }

  return {
    transport: 'stdio',
    command: config.command,
    ...(config.args && config.args.length > 0 ? { args: [...config.args] } : {}),
    ...(config.env && Object.keys(config.env).length > 0 ? { env: { ...config.env } } : {}),
    ...(config.cwd ? { cwd: config.cwd } : {}),
    ...base
  }
}

function cleanStringRecord(record: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!record) return undefined
  const entries = Object.entries(record)
    .map(([k, v]) => [k.trim(), v] as const)
    .filter(([k]) => k.length > 0)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function cleanToolExposure(
  record: Record<string, PiMcpExposure> | undefined
): Record<string, PiMcpExposure> | undefined {
  if (!record) return undefined
  const entries = Object.entries(record)
    .map(([k, v]) => [k.trim(), v] as const)
    .filter(([k]) => k.length > 0)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function cleanOAuthConfig(oauth: PiMcpOAuthConfig | undefined): PiMcpOAuthConfig | undefined {
  if (!oauth) return undefined
  const out: PiMcpOAuthConfig = {}
  if (oauth.clientId?.trim()) out.clientId = oauth.clientId.trim()
  if (oauth.clientSecret?.trim()) out.clientSecret = oauth.clientSecret.trim()
  if (oauth.callbackPort !== undefined && Number.isInteger(oauth.callbackPort)) {
    out.callbackPort = oauth.callbackPort
  }
  if (oauth.callbackUrl?.trim()) out.callbackUrl = oauth.callbackUrl.trim()
  if (oauth.scope?.trim()) out.scope = oauth.scope.trim()
  if (oauth.clientName?.trim()) out.clientName = oauth.clientName.trim()
  if (oauth.clientRegistration && oauth.clientRegistration !== 'auto') {
    out.clientRegistration = oauth.clientRegistration as PiMcpOAuthClientRegistration
  }
  if (oauth.authServerMetadataUrl?.trim()) {
    out.authServerMetadataUrl = oauth.authServerMetadataUrl.trim()
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Converts GUI form input into a validated, canonical Pi `mcp.json` server object. */
export function inputToRawConfig(
  name: string,
  input: PiMcpServerConfigInput,
  scope: PiPackageScope
): Record<string, unknown> {
  const trimmedName = name.trim()
  if (!trimmedName) {
    throw new Error('Server name cannot be empty.')
  }

  const raw: Record<string, unknown> = {}
  if (input.transport === 'http') {
    raw.url = input.url.trim()
    const headers = cleanStringRecord(input.headers)
    if (headers) raw.headers = headers
    if (input.authProvider?.trim()) {
      if (scope === 'project') {
        throw new Error('Provider token auth is only allowed in global mcp.json.')
      }
      raw.auth = { provider: input.authProvider.trim() }
    }
    const oauth = cleanOAuthConfig(input.oauth)
    if (oauth) raw.oauth = oauth
  } else {
    raw.command = input.command.trim()
    const args = (input.args ?? []).map((arg) => arg.trim()).filter((arg) => arg.length > 0)
    if (args.length > 0) raw.args = args
    const env = cleanStringRecord(input.env)
    if (env) raw.env = env
    if (input.cwd?.trim()) raw.cwd = input.cwd.trim()
  }

  if (input.enabled === false) raw.enabled = false
  if (input.exposure && input.exposure !== 'codemode') raw.exposure = input.exposure
  const toolExposure = cleanToolExposure(input.toolExposure)
  if (toolExposure) raw.toolExposure = toolExposure
  if (input.description?.trim()) raw.description = input.description.trim()
  if (input.timeout !== undefined && Number.isFinite(input.timeout)) {
    raw.timeout = input.timeout
  }
  if (input.protocol && input.protocol !== 'auto') raw.protocol = input.protocol

  const validated = validatePiMcpServerEntry(trimmedName, raw)
  if (typeof validated === 'string') {
    throw new Error(validated)
  }
  return raw
}

function editMcpFile(
  filePath: string,
  mutate: (servers: Record<string, unknown> | undefined, parsed: Record<string, unknown>) => boolean
): void {
  const text = existsSync(filePath)
    ? readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, '')
    : undefined
  const parsed: unknown = text === undefined || !text.trim() ? {} : JSON.parse(text)
  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    throw new Error(`${filePath}: expected an object with an "mcpServers" object`)
  }
  const servers = isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined
  if (!mutate(servers, parsed)) return

  const indent = (text && /^([ \t]+)\S/m.exec(text)?.[1]) || '  '
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(parsed, null, indent)}\n`, 'utf8')
}

export function savePiMcpServer(options: {
  filePath: string
  name: string
  scope: PiPackageScope
  config: PiMcpServerConfigInput
  previousName?: string
}): void {
  const trimmedName = options.name.trim()
  const raw = inputToRawConfig(trimmedName, options.config, options.scope)

  editMcpFile(options.filePath, (servers, parsed) => {
    const target: Record<string, unknown> = servers ? { ...servers } : {}
    if (options.previousName && options.previousName !== trimmedName) {
      delete target[options.previousName]
    }
    const clash = Object.keys(target).find(
      (other) => other !== trimmedName && mcpNamespace(other) === mcpNamespace(trimmedName)
    )
    if (clash) {
      throw new Error(`server "${trimmedName}" conflicts with "${clash}"`)
    }
    target[trimmedName] = raw
    parsed.mcpServers = target
    return true
  })
}

export function removePiMcpServer(filePath: string, name: string): boolean {
  if (!existsSync(filePath)) return false
  let removed = false
  editMcpFile(filePath, (servers, parsed) => {
    if (!servers || servers[name] === undefined) return false
    const next = { ...servers }
    delete next[name]
    parsed.mcpServers = next
    removed = true
    return true
  })
  return removed
}

export function patchPiMcpServer(options: {
  filePath: string
  name: string
  patch: PiMcpServerPatch
  asOverride?: boolean
}): void {
  editMcpFile(options.filePath, (servers, parsed) => {
    const target: Record<string, unknown> = servers ? { ...servers } : {}
    let entry = target[options.name]
    if (entry === undefined && options.asOverride) {
      entry = {}
    }
    if (!isRecord(entry)) {
      throw new Error(`${options.filePath} does not define MCP server "${options.name}"`)
    }
    const nextEntry: Record<string, unknown> = { ...entry }
    const keepDefaults = isMcpServerOverride(nextEntry)

    if (options.patch.enabled !== undefined) {
      if (options.patch.enabled && !keepDefaults) {
        delete nextEntry.enabled
      } else {
        nextEntry.enabled = options.patch.enabled
      }
    }

    if (options.patch.exposure !== undefined) {
      if (!EXPOSURE_SET.has(options.patch.exposure)) {
        throw new Error(`Invalid exposure "${options.patch.exposure}".`)
      }
      if (options.patch.exposure === 'codemode' && !keepDefaults) {
        delete nextEntry.exposure
      } else {
        nextEntry.exposure = options.patch.exposure
      }
    }

    if (options.patch.toolExposure !== undefined) {
      const cleaned = cleanToolExposure(options.patch.toolExposure)
      if (cleaned) {
        nextEntry.toolExposure = cleaned
      } else {
        delete nextEntry.toolExposure
      }
    }

    target[options.name] = nextEntry
    parsed.mcpServers = target
    return true
  })
}

export function setPiMcpAutoEnableCodemode(filePath: string, value: boolean | null): void {
  editMcpFile(filePath, (_servers, parsed) => {
    if (value === null) {
      if (parsed.autoEnableCodemode === undefined) return false
      delete parsed.autoEnableCodemode
    } else {
      parsed.autoEnableCodemode = value
    }
    return true
  })
}
