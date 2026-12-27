import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Chat layout CSS constraints', () => {
  it('defines a 600px max-width for chat body, composer, and voice stage while leaving the header full-width', () => {
    const stylesCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/styles.css'),
      'utf8'
    )
    const voiceCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/voice.css'),
      'utf8'
    )

    expect(stylesCss).toContain('--chat-content-max-width: 600px;')
    expect(stylesCss).toMatch(
      /\.sidechat-scroll-inner[\s\S]*?max-width:\s*var\(--chat-content-max-width,\s*600px\);[\s\S]*?margin-inline:\s*auto;/
    )
    expect(stylesCss).toMatch(
      /\.sidechat-composer-inner[\s\S]*?max-width:\s*var\(--chat-content-max-width,\s*600px\);[\s\S]*?margin-inline:\s*auto;/
    )
    expect(voiceCss).toMatch(
      /\.voice-transcript-list[\s\S]*?max-width:\s*var\(--chat-content-max-width,\s*600px\);/
    )
    expect(stylesCss).not.toMatch(
      /\.sidechat-header\s*\{[^}]*max-width:\s*var\(--chat-content-max-width/
    )
    expect(stylesCss).toMatch(
      /\.sidechat-sessions-pane\s*\{[^}]*max-width:\s*calc\(100%\s*-\s*320px\)/
    )
  })
})
