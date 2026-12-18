import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitAuthorWarning, loadConfig } from './config.ts'

describe('loadConfig', () => {
  it('runs with nothing set: slots from the machine, no auto-update, no git author', () => {
    expect(loadConfig({}, { cpus: 8, memoryBytes: 10 * 1024 ** 3 })).toMatchObject({
      dataDir: join(homedir(), '.corral', 'runner'),
      gitAuthor: null,
      slots: 4,
      slotSource: { kind: 'derived' },
      autoUpdate: false
    })
  })

  it('reads every value from the environment', () => {
    expect(loadConfig({
      CORRAL_RUNNER_DATA_DIR: '/data/runner',
      CORRAL_SERVER_URL: 'http://server:4100',
      CORRAL_RUNNER_NAME: 'home-server',
      CORRAL_CLAUDE_BIN: '/usr/local/bin/claude',
      CORRAL_CODEX_BIN: '/opt/codex/bin/codex',
      CORRAL_ANTIGRAVITY_BIN: '/opt/agy/bin/agy',
      CORRAL_GIT_AUTHOR_NAME: 'Configured Person',
      CORRAL_GIT_AUTHOR_EMAIL: 'configured@example.com',
      CORRAL_PM_WARM_SECONDS: '0',
      CORRAL_TITLE_MODEL: 'claude-haiku-5-5',
      CORRAL_RUNNER_SLOTS: '2',
      CORRAL_RUNNER_ROLES: 'developer, reviewer',
      CORRAL_RUNNER_TOKEN: 'secret',
      CORRAL_BUILD_SHA: 'abc123',
      CORRAL_RUNNER_AUTO_UPDATE: 'true',
      HOME: '/home/runner',
      CODEX_HOME: '/config/codex'
    })).toEqual({
      runnerToken: 'secret',
      joinToken: undefined,
      dataDir: '/data/runner',
      stableUrl: new URL('http://server:4100'),
      name: 'home-server',
      claudeBin: '/usr/local/bin/claude',
      claudeConfigDir: '/home/runner/.claude',
      codexBin: '/opt/codex/bin/codex',
      codexHome: '/config/codex',
      antigravityBin: '/opt/agy/bin/agy',
      antigravityHome: '/home/runner/.gemini/antigravity-cli',
      gitAuthor: { name: 'Configured Person', email: 'configured@example.com' },
      pmWarmSeconds: 0,
      smallModel: 'claude-haiku-5-5',
      slots: 2,
      slotSource: { kind: 'explicit' },
      roles: ['developer', 'reviewer'],
      buildSha: 'abc123',
      autoUpdate: true
    })
  })

  it('dials CORRAL_STABLE_URL, or the older CORRAL_SERVER_URL, and rejects one that does not parse', () => {
    expect(loadConfig({ CORRAL_STABLE_URL: 'http://stable:4300', CORRAL_SERVER_URL: 'http://server:4100' }).stableUrl.href).toBe('http://stable:4300/')
    expect(() => loadConfig({ CORRAL_STABLE_URL: 'not a url' })).toThrow(/CORRAL_STABLE_URL/)
  })

  it('rejects a PM warm time that is not a whole number of seconds', () => {
    expect(() => loadConfig({ CORRAL_PM_WARM_SECONDS: '-1' })).toThrow(/CORRAL_PM_WARM_SECONDS/)
    expect(() => loadConfig({ CORRAL_PM_WARM_SECONDS: 'soon' })).toThrow(/CORRAL_PM_WARM_SECONDS/)
    expect(() => loadConfig({ CORRAL_RUNNER_SLOTS: '0' })).toThrow(/CORRAL_RUNNER_SLOTS/)
    expect(() => loadConfig({ CORRAL_RUNNER_SLOTS: 'two' })).toThrow(/CORRAL_RUNNER_SLOTS/)
    expect(() => loadConfig({ CORRAL_RUNNER_ROLES: 'developer,tester' })).toThrow(/CORRAL_RUNNER_ROLES/)
  })

  it('needs both git author settings, and warns at startup without them', () => {
    const unset = loadConfig({})
    const halfSet = loadConfig({ CORRAL_GIT_AUTHOR_EMAIL: 'configured@example.com' })
    const set = loadConfig({ CORRAL_GIT_AUTHOR_NAME: 'Configured Person', CORRAL_GIT_AUTHOR_EMAIL: 'configured@example.com' })
    expect(halfSet.gitAuthor).toBeNull()
    expect(gitAuthorWarning(unset)).toEqual(expect.any(String))
    expect(gitAuthorWarning(halfSet)).toEqual(expect.any(String))
    expect(gitAuthorWarning(set)).toBeNull()
  })
})
