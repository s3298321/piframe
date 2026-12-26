import { describe, expect, it } from 'vitest'
import { buildDevElectronEnv, parseDevCliOptions } from '../../scripts/electron.mjs'

describe('parseDevCliOptions', () => {
  it('defaults to isolated mode with reset disabled', () => {
    expect(parseDevCliOptions([], {})).toEqual({ isolate: true, reset: false })
  })

  it('enables reset on --reset', () => {
    expect(parseDevCliOptions(['--reset'], {})).toEqual({ isolate: true, reset: true })
  })

  it('disables isolation on --no-isolate or PIFRAME_DEV_ISOLATED=0', () => {
    expect(parseDevCliOptions(['--no-isolate'], {})).toEqual({ isolate: false, reset: false })
    expect(parseDevCliOptions([], { PIFRAME_DEV_ISOLATED: '0' })).toEqual({
      isolate: false,
      reset: false
    })
    expect(parseDevCliOptions([], { PIFRAME_DEV_ISOLATED: 'false' })).toEqual({
      isolate: false,
      reset: false
    })
  })
})

describe('buildDevElectronEnv', () => {
  it('injects isolated PIFRAME_HOME, PI_CODING_AGENT_DIR, PIFRAME_USER_DATA_DIR and strips session/node overrides', () => {
    const env = buildDevElectronEnv(
      {
        PATH: '/usr/bin',
        ELECTRON_RUN_AS_NODE: '1',
        PI_CODING_AGENT_SESSION_DIR: '/Users/me/custom-sessions',
        PIFRAME_HOME: '/Users/me/.piframe',
        PI_CODING_AGENT_DIR: '/Users/me/.pi/agent'
      },
      'http://localhost:5195/',
      {
        piframeHomeDir: '/tmp/piframe-dev/piframe-home',
        piAgentDir: '/tmp/piframe-dev/pi-agent',
        userDataDir: '/tmp/piframe-dev/user-data'
      }
    )

    expect(env.ELECTRON_RENDERER_URL).toBe('http://localhost:5195/')
    expect(env.PIFRAME_HOME).toBe('/tmp/piframe-dev/piframe-home')
    expect(env.PI_CODING_AGENT_DIR).toBe('/tmp/piframe-dev/pi-agent')
    expect(env.PIFRAME_USER_DATA_DIR).toBe('/tmp/piframe-dev/user-data')
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.PI_CODING_AGENT_SESSION_DIR).toBeUndefined()
  })

  it('preserves base environment paths when devEnv is null (--no-isolate)', () => {
    const env = buildDevElectronEnv(
      {
        PATH: '/usr/bin',
        ELECTRON_RUN_AS_NODE: '1',
        PI_CODING_AGENT_SESSION_DIR: '/Users/me/custom-sessions',
        PIFRAME_HOME: '/Users/me/.piframe',
        PI_CODING_AGENT_DIR: '/Users/me/.pi/agent'
      },
      'http://localhost:5195/',
      null
    )

    expect(env.ELECTRON_RENDERER_URL).toBe('http://localhost:5195/')
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.PIFRAME_HOME).toBe('/Users/me/.piframe')
    expect(env.PI_CODING_AGENT_DIR).toBe('/Users/me/.pi/agent')
    expect(env.PI_CODING_AGENT_SESSION_DIR).toBe('/Users/me/custom-sessions')
  })
})
