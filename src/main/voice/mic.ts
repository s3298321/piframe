/**
 * Single-owner process-wide microphone capture lease shared by chat dictation
 * and voice-to-voice mode so only one window/feature captures audio at a time.
 */

let owner: number | null = null

export function wantsMic(senderId?: number): boolean {
  return owner !== null && (senderId === undefined || owner === senderId)
}

export function holdMic(senderId: number): () => void {
  if (owner !== null) {
    throw new Error('Stop the current dictation or voice session first.')
  }
  owner = senderId
  let released = false
  return () => {
    if (released) return
    released = true
    if (owner === senderId) {
      owner = null
    }
  }
}
