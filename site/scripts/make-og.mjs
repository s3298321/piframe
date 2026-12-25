// Draws public/og.png (1200x630) on Bond #111110 with the 4x4 tricolor mark
// and the piframe slogan. Run by hand (`node scripts/make-og.mjs`) when brand
// or slogan changes, and commit the result.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'

const siteDir = resolve(import.meta.dirname, '..')
const outDir = join(siteDir, 'public')
mkdirSync(outDir, { recursive: true })

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#111110"/>
  <rect x="44" y="44" width="1112" height="542" rx="14" fill="none" stroke="#2c2c32" stroke-width="1.5"/>

  <!-- 4x4 crisp tricolor piframe mark (scaled to 80x80 at x=96, y=104) -->
  <g transform="translate(96 104) scale(20)" shape-rendering="crispEdges">
    <rect x="0" y="0" width="2" height="1" fill="#f08f88"/>
    <rect x="0" y="1" width="1" height="1" fill="#f08f88"/>
    <rect x="1" y="1" width="2" height="1" fill="#4d9abf"/>
    <rect x="1" y="2" width="1" height="1" fill="#4d9abf"/>
    <rect x="2" y="2" width="2" height="2" fill="#f1be58"/>
  </g>

  <text x="200" y="158" font-family="SF Pro Display, Inter, Helvetica Neue, Arial, sans-serif" font-size="40" font-weight="600" letter-spacing="-0.8" fill="#dedee3">piframe</text>

  <text x="96" y="308" font-family="Georgia, Times New Roman, serif" font-size="64" font-weight="400" letter-spacing="-1.2" fill="#dedee3">There are many agent harnesses.</text>
  <text x="96" y="388" font-family="Georgia, Times New Roman, serif" font-size="64" font-weight="400" letter-spacing="-1.2" fill="#dedee3">This is <tspan font-style="italic" fill="#4d9abf">one of them.</tspan></text>

  <line x1="96" y1="452" x2="1104" y2="452" stroke="#2c2c32" stroke-width="1"/>

  <text x="96" y="510" font-family="SF Pro Text, Inter, Helvetica Neue, Arial, sans-serif" font-size="24" fill="#a5a5af">Local-first Mac desktop workspace built on the Pi coding agent SDK · piframe.dev</text>
</svg>`

await sharp(Buffer.from(svg))
  .png({ compressionLevel: 9 })
  .toFile(join(outDir, 'og.png'))

console.log('Wrote public/og.png')
