import { describe, expect, it } from 'vitest'
import { IPC_CHANNELS } from '../src/shared/ipc'
import { DEFAULT_VAULT_SETTINGS } from '../src/shared/types'

describe('shared contracts', () => {
  it('exposes unique IPC channel names across all namespaces', () => {
    const channels = Object.values(IPC_CHANNELS).flatMap((group) => Object.values(group))
    expect(channels.length).toBeGreaterThan(30)
    expect(new Set(channels).size).toBe(channels.length)
    expect(IPC_CHANNELS.pi.searchSessions).toBe('pi:searchSessions')
    expect(IPC_CHANNELS.pi.setViewedSession).toBe('pi:setViewedSession')
    expect(IPC_CHANNELS.pi.getPendingQuestions).toBe('pi:getPendingQuestions')
    expect(IPC_CHANNELS.pi.advanceQuestion).toBe('pi:advanceQuestion')
    expect(IPC_CHANNELS.pi.submitQuestions).toBe('pi:submitQuestions')
    expect(IPC_CHANNELS.office.writeDocument).toBe('office:writeDocument')
    expect(IPC_CHANNELS.office.writeSpreadsheet).toBe('office:writeSpreadsheet')
    expect(IPC_CHANNELS.office.convertToModern).toBe('office:convertToModern')
    expect(IPC_CHANNELS.office.saveAsCopy).toBe('office:saveAsCopy')
    expect(IPC_CHANNELS.office.exportDocumentPdf).toBe('office:exportDocumentPdf')
    expect(IPC_CHANNELS.venvs.list).toBe('venvs:list')
    expect(IPC_CHANNELS.venvs.pickLocation).toBe('venvs:pickLocation')
    expect(IPC_CHANNELS.venvs.create).toBe('venvs:create')
    expect(IPC_CHANNELS.venvs.registerExisting).toBe('venvs:registerExisting')
    expect(IPC_CHANNELS.venvs.repair).toBe('venvs:repair')
    expect(IPC_CHANNELS.venvs.remove).toBe('venvs:remove')
    expect(IPC_CHANNELS.venvs.bundledStatus).toBe('venvs:bundledStatus')
    expect(IPC_CHANNELS.venvs.progress).toBe('venvs:progress')
    expect(IPC_CHANNELS.notebook.getVenv).toBe('notebook:getVenv')
    expect(IPC_CHANNELS.notebook.setVenv).toBe('notebook:setVenv')
    expect(IPC_CHANNELS.notebook.getStatus).toBe('notebook:getStatus')
    expect(IPC_CHANNELS.notebook.runCell).toBe('notebook:runCell')
    expect(IPC_CHANNELS.notebook.interrupt).toBe('notebook:interrupt')
    expect(IPC_CHANNELS.notebook.restart).toBe('notebook:restart')
    expect(IPC_CHANNELS.notebook.stop).toBe('notebook:stop')
    expect(IPC_CHANNELS.notebook.event).toBe('notebook:event')
  })

  it('uses .assets as default vault assets directory', () => {
    expect(DEFAULT_VAULT_SETTINGS.assetsDir).toBe('.assets')
    expect(DEFAULT_VAULT_SETTINGS.theme).toBe('bond')
  })
})
