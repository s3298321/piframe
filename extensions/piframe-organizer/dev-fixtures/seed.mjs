import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const TACTICALS_REL_DIR = path.join(
  '.pi',
  'piframe-extension-data',
  'piframe-organizer',
  'tacticals'
)

function pad2(n) {
  return n < 10 ? `0${n}` : String(n)
}

function formatLocalDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

function formatLocalDateTime(date) {
  return `${formatLocalDate(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function shiftDays(base, days) {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days)
}

function patchActionsDueAt(vaultDir, filename, dueByActionId) {
  const filePath = path.join(vaultDir, TACTICALS_REL_DIR, filename)
  if (!existsSync(filePath)) return
  const data = JSON.parse(readFileSync(filePath, 'utf8'))
  if (!Array.isArray(data.actions)) return
  let changed = false
  for (const action of data.actions) {
    if (action && typeof action.id === 'string' && Object.hasOwn(dueByActionId, action.id)) {
      action.dueAt = dueByActionId[action.id]
      changed = true
    }
  }
  if (changed) {
    writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  }
}

/**
 * Refreshes relative `dueAt` dates on Organizer fixture tacticals at scaffold time so
 * both the local dev vault (`npm run dev` / `npm run dev:reset`) and onboarding's
 * Example Vault always showcase green, yellow (<24h), red (overdue), and no-dot
 * (done/cancelled-only) action indicators regardless of the current calendar date.
 */
export async function seed({ vaultDir }) {
  const now = new Date()
  const inFourHours = new Date(now.getTime() + 4 * 60 * 60 * 1000)

  // Red card (overdue yesterday + today yellow + cancelled)
  patchActionsDueAt(
    vaultDir,
    'Test every file handler in Bond and Panda themes--t-verify-handlers.json',
    {
      'act-vh-1': formatLocalDate(shiftDays(now, -1)),
      'act-vh-2': formatLocalDate(now),
      'act-vh-3': formatLocalDate(shiftDays(now, -2))
    }
  )

  // Yellow card in "Action planned" (+4h datetime + future date)
  patchActionsDueAt(
    vaultDir,
    'Sync with beta testers on Organizer actions--t-beta-sync.json',
    {
      'act-beta-1': formatLocalDateTime(inFourHours),
      'act-beta-2': formatLocalDate(shiftDays(now, 3))
    }
  )

  // Green card in "Action planned" (+6 days future date + undated + done past)
  patchActionsDueAt(
    vaultDir,
    'Publish v0.2 release checklist--t-release-checklist.json',
    {
      'act-rel-1': formatLocalDate(shiftDays(now, 6)),
      'act-rel-2': null,
      'act-rel-3': formatLocalDate(shiftDays(now, -2))
    }
  )

  // No-dot card in "Waiting" (done + cancelled only, both in the past)
  patchActionsDueAt(
    vaultDir,
    'Confirm upstream Pi SDK release notes--t-upstream-sdk.json',
    {
      'act-sdk-1': formatLocalDate(shiftDays(now, -3)),
      'act-sdk-2': formatLocalDate(shiftDays(now, -1))
    }
  )
}
