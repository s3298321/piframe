import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Chat layout CSS constraints', () => {
  it('defines a 690px max-width for chat header, body, composer, and voice stage with header drop shadow and scroll fade', () => {
    const stylesCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/styles.css'),
      'utf8'
    )
    const voiceCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/voice.css'),
      'utf8'
    )

    expect(stylesCss).toContain('--chat-content-max-width: 690px;')
    expect(stylesCss).toMatch(
      /\.sidechat-scroll-inner[\s\S]*?max-width:\s*var\(--chat-content-max-width,\s*690px\);[\s\S]*?margin-inline:\s*auto;/
    )
    expect(stylesCss).toMatch(
      /\.sidechat-composer-inner[\s\S]*?max-width:\s*var\(--chat-content-max-width,\s*690px\);[\s\S]*?margin-inline:\s*auto;/
    )
    expect(voiceCss).toMatch(
      /\.voice-transcript-list[\s\S]*?max-width:\s*var\(--chat-content-max-width,\s*690px\);/
    )
    expect(stylesCss).toMatch(
      /\.sidechat-header\s*\{[^}]*width:\s*calc\(100%\s*-\s*1\.5rem\);[^}]*max-width:\s*var\(--chat-content-max-width,\s*690px\);[^}]*margin-inline:\s*auto;/
    )
    expect(stylesCss).toMatch(/\.sidechat-header\s*\{[^}]*box-shadow:[^}]*rgb\(var\(--shadow-rgb\)/)
    expect(stylesCss).toMatch(/\.sidechat-scroll\s*\{[^}]*mask-image:\s*linear-gradient\(to bottom,\s*transparent 0/)
    expect(stylesCss).toMatch(
      /\.sidechat-sessions-pane\s*\{[^}]*max-width:\s*calc\(100%\s*-\s*320px\)/
    )
    // .sidechat must always lay out .sidechat-main and .sidechat-sessions-pane in a row
    // so the hidden sessions pane (height: 100%) never steals vertical height and pushes the composer to the top.
    expect(stylesCss).toMatch(/\.sidechat\s*\{[^}]*flex-direction:\s*row;/)
    expect(stylesCss).toMatch(/\.sidechat-main\s*\{[^}]*height:\s*100%;/)
  })

  it('aligns the core file header fill height with the 40px project and chat header pills', () => {
    const workspaceCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/workspace/workspace.css'),
      'utf8'
    )
    expect(workspaceCss).toMatch(
      /\.workspace-pane\s*>\s*\.pf-pane-header\s*\{[^}]*height:\s*calc\(var\(--pane-heading-height,\s*40px\)\s*\+\s*1px\);/
    )
  })

  it('fades and hides chat chrome inside .sidechat-main during voice entering and active states', () => {
    const voiceCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/voice.css'),
      'utf8'
    )
    expect(voiceCss).toMatch(
      /\.sidechat\s*>\s*\.sidechat-main\s*>\s*:is\(\.sidechat-header,\s*\.sidechat-note,\s*\.sidechat-transcript,\s*\.sidechat-composer\)/
    )
    expect(voiceCss).toMatch(
      /\.sidechat:is\(\.sidechat-voice-entering,\s*\.voice-entering\)\s*>\s*\.sidechat-main\s*>\s*:is\(\.sidechat-header,\s*\.sidechat-note,\s*\.sidechat-transcript,\s*\.sidechat-composer\)[^{]*\{[^}]*opacity:\s*0;/
    )
    expect(voiceCss).toMatch(
      /\.sidechat:is\(\.sidechat-voice-active,\s*\.voice-active\)\s*>\s*\.sidechat-main\s*>\s*:is\(\.sidechat-header,\s*\.sidechat-note,\s*\.sidechat-transcript,\s*\.sidechat-composer\)[^{]*\{[^}]*display:\s*none;/
    )
  })

  it('uses overflow: clip on .app and .writing-sidebar-body so hidden translateY layers cannot scroll .titlebar off-screen', () => {
    const stylesCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/styles.css'),
      'utf8'
    )
    expect(stylesCss).toMatch(/\.app\s*\{[^}]*overflow:\s*clip;/)
    expect(stylesCss).toMatch(/\.writing-sidebar-body\s*\{[^}]*overflow:\s*clip;/)
  })

  it('styles collapsible reasoning traces as a quiet disclosure with a capped scrollable muted body and reduced-motion override', () => {
    const chatCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/chat-presentation.css'),
      'utf8'
    )

    expect(chatCss).toMatch(
      /\.chat-thinking-toggle\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;[^}]*color:\s*var\(--muted\);/
    )
    expect(chatCss).toMatch(
      /\.chat-thinking-body\s*\{[^}]*color:\s*var\(--muted\);[^}]*max-height:\s*220px;[^}]*overflow-y:\s*auto;/
    )
    // Must outrank .chat-turn.assistant .prose (0,3,0) imported later in styles.css so 0.78rem applies.
    expect(chatCss).toMatch(
      /\.chat-turn\.assistant\s+\.chat-thinking-body\s+\.chat-body\.prose\s*\{[^}]*font-size:\s*inherit;/
    )
    expect(chatCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.chat-thinking-toggle[\s\S]*?\.chat-thinking\.streaming\s+\.chat-thinking-label[\s\S]*?animation:\s*none;[\s\S]*?transition:\s*none;/
    )
  })

  it('styles provider subscription limit bars with theme accent, warning, and error variables', () => {
    const stylesCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/styles.css'),
      'utf8'
    )

    expect(stylesCss).toMatch(/\.sidechat-sub-limits\s*\{/)
    expect(stylesCss).toMatch(/\.sidechat-sub-limit-bar\s*\{/)
    expect(stylesCss).toMatch(/\.sidechat-sub-limit-fill\s*\{[^}]*background:\s*var\(--accent\);/)
    expect(stylesCss).toMatch(/\.sidechat-sub-limit-fill\.warning\s*\{[^}]*background:\s*var\(--warn\);/)
    expect(stylesCss).toMatch(/\.sidechat-sub-limit-fill\.exceeded\s*\{[^}]*background:\s*var\(--err\);/)
  })

  it('styles chat prose links with blue theme color and subtle resting underline', () => {
    const chatCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/chat-presentation.css'),
      'utf8'
    )

    expect(chatCss).toMatch(
      /\.chat-turn\s+\.prose\s+a\s*\{[^}]*color:\s*var\(--status-unread,\s*#5ea8ff\);[^}]*text-decoration:\s*underline;/
    )
    expect(chatCss).toMatch(
      /\.chat-turn\s+\.prose\s+a:hover\s*\{[^}]*text-decoration-color:\s*currentColor;/
    )
  })

  it('fades top-scrolled voice transcript messages gracefully with a top mask-image gradient', () => {
    const voiceCss = readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/voice.css'),
      'utf8'
    )
    expect(voiceCss).toMatch(
      /\.voice-transcript-scroll\s*\{[^}]*padding:\s*2rem\s+0\.9rem\s+0\.75rem;/
    )
    expect(voiceCss).toMatch(
      /\.voice-transcript-scroll\s*\{[^}]*-webkit-mask-image:\s*linear-gradient\(to bottom,\s*transparent 0/
    )
    expect(voiceCss).toMatch(
      /\.voice-transcript-scroll\s*\{[^}]*mask-image:\s*linear-gradient\(to bottom,\s*transparent 0/
    )
  })
})
