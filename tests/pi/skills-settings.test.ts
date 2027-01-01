import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { ProjectManager } from '../../src/main/project'

describe('Pi skills discovery and enable/disable via settings.json', () => {
  let tempDir: string
  let userDataDir: string
  let projectDir: string
  let agentDir: string
  let vm: ProjectManager
  let authManager: PiAuthManager
  let extManager: PiframeExtensionManager
  let service: PiSdkService

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-skills-cfg-')))
    userDataDir = path.join(tempDir, 'user-data')
    projectDir = path.join(tempDir, 'project')
    agentDir = path.join(tempDir, 'pi-agent')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(agentDir, { recursive: true })

    vm = new ProjectManager({ piframeHomeDir: userDataDir })
    vm.open(projectDir)
    authManager = new PiAuthManager({ agentDir })
    extManager = new PiframeExtensionManager()
    service = new PiSdkService(vm, {
      authManager,
      extensionManager: extManager,
      agentDir
    })
  })

  afterEach(async () => {
    await service.dispose()
    await extManager.dispose()
    await authManager.dispose()
    vm.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('discovers package-bundled skills and toggles them on/off in settings.json while keeping disabled skills listed', async () => {
    const pkgDir = path.join(tempDir, 'creator-skill-pkg')
    mkdirSync(path.join(pkgDir, 'skills', 'authoring-guide'), { recursive: true })
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify(
        {
          name: 'creator-skill-pkg',
          version: '1.0.0',
          pi: {
            extensions: ['./index.js'],
            skills: ['./skills']
          }
        },
        null,
        2
      ),
      'utf8'
    )
    writeFileSync(path.join(pkgDir, 'index.js'), 'export default function () {}\n', 'utf8')
    writeFileSync(
      path.join(pkgDir, 'skills', 'authoring-guide', 'SKILL.md'),
      `---
name: authoring-guide
description: Pedagogical guidance for creating high-quality courses.
---

# Authoring Guide
Write clear lessons.
`,
      'utf8'
    )

    await service.installPackage(pkgDir, 'user')

    const initialSkills = await service.listSkills()
    const found = initialSkills.find((s) => s.name === 'authoring-guide')
    expect(found).toBeDefined()
    expect(found?.enabled).toBe(true)
    expect(found?.origin).toBe('package')
    expect(found?.description).toContain('Pedagogical guidance')
    expect((await service.listCommands()).some((c) => c.name === 'skill:authoring-guide')).toBe(
      true
    )

    // Disable the skill without uninstalling the package
    const afterDisable = await service.setSkillEnabled(found!.filePath, 'user', false)
    const disabledSkill = afterDisable.find((s) => s.name === 'authoring-guide')
    expect(disabledSkill).toBeDefined()
    expect(disabledSkill?.enabled).toBe(false)
    expect((await service.listCommands()).some((c) => c.name === 'skill:authoring-guide')).toBe(
      false
    )

    const globalSettings = JSON.parse(readFileSync(path.join(agentDir, 'settings.json'), 'utf8'))
    expect(globalSettings.packages).toEqual([
      {
        source: '../creator-skill-pkg',
        skills: ['-skills/authoring-guide/SKILL.md']
      }
    ])

    // Re-enable -> cleans filter back to plain package source string
    const afterEnable = await service.setSkillEnabled(found!.filePath, 'user', true)
    expect(afterEnable.find((s) => s.name === 'authoring-guide')?.enabled).toBe(true)
    expect((await service.listCommands()).some((c) => c.name === 'skill:authoring-guide')).toBe(
      true
    )
    const globalSettingsAfter = JSON.parse(
      readFileSync(path.join(agentDir, 'settings.json'), 'utf8')
    )
    expect(globalSettingsAfter.packages).toEqual(['../creator-skill-pkg'])
  })

  it('discovers and toggles top-level loose skills in ~/.pi/agent/skills/', async () => {
    const skillDir = path.join(agentDir, 'skills', 'my-local-skill')
    mkdirSync(skillDir, { recursive: true })
    const skillFile = path.join(skillDir, 'SKILL.md')
    writeFileSync(
      skillFile,
      `---
name: my-local-skill
description: Local skill description.
---

# Local skill
`,
      'utf8'
    )

    await service.reloadResources()
    const skills = await service.listSkills()
    const skill = skills.find((s) => s.name === 'my-local-skill')
    expect(skill).toBeDefined()
    expect(skill?.origin).toBe('top-level')
    expect(skill?.enabled).toBe(true)

    const afterOff = await service.setSkillEnabled(skill!.filePath, 'user', false)
    expect(afterOff.find((s) => s.name === 'my-local-skill')?.enabled).toBe(false)

    const settingsOff = JSON.parse(readFileSync(path.join(agentDir, 'settings.json'), 'utf8'))
    expect(settingsOff.skills).toContain('-skills/my-local-skill/SKILL.md')

    const afterOn = await service.setSkillEnabled(skill!.filePath, 'user', true)
    expect(afterOn.find((s) => s.name === 'my-local-skill')?.enabled).toBe(true)
  })
})
