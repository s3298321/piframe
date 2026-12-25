// Generates macOS resources/icon.icns from resources/icon.png using sips + iconutil.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const resources = resolve(dirname(fileURLToPath(import.meta.url)), '../resources')
const source = join(resources, 'icon.png')
const work = mkdtempSync(join(tmpdir(), 'piframe-icon-'))

try {
  const iconset = join(work, 'piframe.iconset')
  mkdirSync(iconset)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const px = size * scale
      const out = join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)
      execFileSync('/usr/bin/sips', ['-z', String(px), String(px), source, '--out', out], {
        stdio: 'ignore'
      })
    }
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', join(resources, 'icon.icns')])
  console.log('Built resources/icon.icns from resources/icon.png')
} finally {
  rmSync(work, { recursive: true, force: true })
}
