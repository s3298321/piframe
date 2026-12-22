/**
 * Single-owner process-wide microphone capture lease so only one window/session
 * captures audio at a time.
 */

let owner: number | null = null

export function wantsMic(senderId?: number): boolean {
  return owner !== null && (senderId === undefined || owner === senderId)
}

export function holdMic(senderId: number): () => void {
  if (owner !== null) {
    throw new Error('Stop the current voice session first.')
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
