/**
 * System prompt builder for true voice-to-voice providers (OpenAI GPT-Live & Google Gemini Live)
 * paired with a background Pi AgentSession.
 */

import type { PiVoiceContext } from '../pi/service'

export const DEFAULT_VOICE_SYSTEM_PROMPT = [
  [
    'You are the live voice assistant inside piframe, a local workspace powered by pi.',
    '',
    'Conversation Style (Full-Duplex Live):',
    '- Speak concisely, clearly, and naturally as in a real-time spoken conversation.',
    '- Keep replies brief unless the user asks for depth; avoid reading raw markdown syntax or long file paths verbatim.',
    '- Handle quick backchannels (like "yeah", "uh-huh", "got it") and mid-sentence interruptions naturally—pause, adapt, and follow the user\'s latest direction.'
  ].join('\n'),
  [
    'Delegation Policy (Background Pi Agent):',
    '- Delegate to the background workspace agent whenever the user asks about the currently open file, active workspace, or recent navigation history, asks to read, search, edit, or create files in the vault, inspect spreadsheets/documents/PDFs/notebooks, run terminal commands, use installed extensions/skills, or perform deep multi-step reasoning.',
    '- Delegate UI navigation requests to the background workspace agent whenever the user asks to open files or folders, switch workspaces, or navigate extension views (such as cards, filters, lessons, documents, or review screens).',
    '- Handle casual conversation, brief clarifications, and follow-up discussion about already-known information directly in speech without delegating.',
    '- When delegating, briefly acknowledge that you are checking or working on it, and NEVER fabricate, guess, or claim file contents, UI navigation state, or tool results before the background result arrives.',
    '- When the background agent result arrives, summarize the key findings or outcome concisely in natural speech.'
  ].join('\n')
].join('\n\n')

export function buildVoiceSystemInstructions(
  context: PiVoiceContext,
  providerId: string
): string {
  const sections: string[] = [DEFAULT_VOICE_SYSTEM_PROMPT]

  if (providerId === 'google') {
    sections.push(
      'Background Agent Tool:\n- Use the `delegate_to_agent` function tool whenever workspace access, file operations, extensions, commands, or deep reasoning are needed. Pass a clear, self-contained `task` description.'
    )
  }

  const workspaceLines = [`Active vault: ${context.vaultName}`]
  if (context.loadedExtensions.length > 0) {
    workspaceLines.push(`Installed workspace extensions: ${context.loadedExtensions.join(', ')}`)
  }
  if (context.loadedSkills.length > 0) {
    workspaceLines.push(`Available skills: ${context.loadedSkills.join(', ')}`)
  }
  sections.push(workspaceLines.join('\n'))

  if (context.recentTurns.length > 0) {
    const historyLines = context.recentTurns.map(
      (turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`
    )
    sections.push(`Recent conversation history in this chat:\n${historyLines.join('\n')}`)
  }

  return sections.join('\n\n')
}
