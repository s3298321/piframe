/**
 * Pure PCM16 / WAV audio encoding and speech RMS metering utilities for renderer dictation.
 */

export { downsampleToPcm16, pcm16ToBase64 } from '../voice/google-live-transport'

/** Computes root-mean-square energy of a mono Float32 PCM frame. */
export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i]!
    sumSq += v * v
  }
  return Math.sqrt(sumSq / samples.length)
}

/**
 * Encodes one or more 16-bit signed little-endian mono PCM chunks into a standard
 * 44-byte RIFF/WAVE binary container (`audio/wav`).
 */
export function encodePcm16ToWav(
  chunks: readonly Int16Array[],
  sampleRate = 16_000
): Uint8Array {
  let totalSamples = 0
  for (const chunk of chunks) {
    totalSamples += chunk.length
  }

  const numChannels = 1
  const bitsPerSample = 16
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8
  const blockAlign = (numChannels * bitsPerSample) / 8
  const dataByteLength = totalSamples * 2
  const buffer = new ArrayBuffer(44 + dataByteLength)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }

  // RIFF chunk descriptor
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataByteLength, true)
  writeAscii(8, 'WAVE')

  // fmt sub-chunk
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // Subchunk1Size (16 for PCM)
  view.setUint16(20, 1, true) // AudioFormat (1 = PCM)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)

  // data sub-chunk
  writeAscii(36, 'data')
  view.setUint32(40, dataByteLength, true)

  let offset = 44
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      view.setInt16(offset, chunk[i]!, true)
      offset += 2
    }
  }

  return new Uint8Array(buffer)
}
