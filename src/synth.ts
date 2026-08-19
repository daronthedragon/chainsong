import type { NoteEvent, Score, Voice } from './music.js'

export const SAMPLE_RATE = 44_100

/**
 * Simple envelope: attack, then exponential-ish decay to a sustain, then
 * release after the note ends. Times in seconds.
 */
interface Envelope {
  attack: number
  decay: number
  sustain: number
  release: number
}

const ENVELOPES: Record<Voice, Envelope> = {
  lead: { attack: 0.01, decay: 0.15, sustain: 0.55, release: 0.25 },
  pad: { attack: 0.6, decay: 0.4, sustain: 0.8, release: 1.2 },
  bass: { attack: 0.02, decay: 0.3, sustain: 0.7, release: 0.4 },
  blob: { attack: 0.005, decay: 0.12, sustain: 0.0, release: 0.1 },
  hat: { attack: 0.001, decay: 0.02, sustain: 0.0, release: 0.02 },
}

function envelope(env: Envelope, t: number, length: number): number {
  if (t < 0) return 0
  if (t < env.attack) return t / env.attack
  if (t < env.attack + env.decay) {
    const p = (t - env.attack) / env.decay
    return 1 - (1 - env.sustain) * p
  }
  if (t < length) return env.sustain
  const r = (t - length) / env.release
  return r >= 1 ? 0 : env.sustain * (1 - r) * (1 - r)
}

/** Total seconds a note is audible, including its release tail. */
const audibleLength = (voice: Voice, length: number): number => length + ENVELOPES[voice].release

/**
 * A small pseudo-random generator so the hat noise is deterministic: the
 * same blocks always produce byte-identical audio.
 */
function lcg(seed: number): () => number {
  let state = seed >>> 0 || 1
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

/** Each voice is a different timbre, so layers stay distinguishable. */
function oscillator(voice: Voice, frequency: number, t: number, noise: () => number): number {
  const phase = 2 * Math.PI * frequency * t
  switch (voice) {
    case 'lead': {
      // Sine with a touch of second harmonic: round but not dull.
      return Math.sin(phase) * 0.8 + Math.sin(2 * phase) * 0.2
    }
    case 'pad': {
      // Two slightly detuned sines beat against each other: width.
      return (Math.sin(phase) + Math.sin(phase * 1.003)) * 0.5
    }
    case 'bass': {
      // Soft triangle: present without mud.
      return (2 / Math.PI) * Math.asin(Math.sin(phase))
    }
    case 'blob': {
      // A sine that drops in pitch over its short life: a thump.
      const sweep = Math.max(0.25, 1 - t * 6)
      return Math.sin(2 * Math.PI * frequency * sweep * t)
    }
    case 'hat': {
      return noise() * 2 - 1
    }
  }
}

/** Mix every event into a mono float buffer, then soft-limit. */
export function render(score: Score): Float32Array {
  const totalSamples = Math.ceil(score.duration * SAMPLE_RATE)
  const out = new Float32Array(totalSamples)
  const noise = lcg(0x5eed)

  for (const ev of score.events) {
    const start = Math.floor(ev.at * SAMPLE_RATE)
    const span = audibleLength(ev.voice, ev.length)
    const count = Math.min(totalSamples - start, Math.ceil(span * SAMPLE_RATE))
    if (count <= 0) continue

    const env = ENVELOPES[ev.voice]
    for (let i = 0; i < count; i++) {
      const t = i / SAMPLE_RATE
      const amp = envelope(env, t, ev.length) * ev.velocity
      if (amp <= 0) continue
      out[start + i] = (out[start + i] as number) + oscillator(ev.voice, ev.frequency, t, noise) * amp
    }
  }

  // Soft clip with tanh. Stacked voices can exceed 1.0 and a hard clip
  // sounds like a torn speaker.
  let peak = 0
  for (let i = 0; i < out.length; i++) {
    const v = Math.tanh((out[i] as number) * 0.9)
    out[i] = v
    if (Math.abs(v) > peak) peak = Math.abs(v)
  }

  // Normalise to leave a little headroom.
  if (peak > 0) {
    const gain = 0.89 / peak
    for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) * gain
  }

  return out
}

/** 16-bit PCM mono WAV, little-endian. */
export function encodeWav(samples: Float32Array, sampleRate = SAMPLE_RATE): Buffer {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = Buffer.alloc(44 + dataSize)

  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16) // PCM chunk size
  buffer.writeUInt16LE(1, 20) // PCM format
  buffer.writeUInt16LE(1, 22) // mono
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * bytesPerSample, 28)
  buffer.writeUInt16LE(bytesPerSample, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] as number))
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2)
  }

  return buffer
}

/** Which event types were actually used, for the summary line. */
export function voiceCounts(score: Score): Record<Voice, number> {
  const counts: Record<Voice, number> = { lead: 0, pad: 0, bass: 0, blob: 0, hat: 0 }
  for (const ev of score.events) counts[ev.voice]++
  return counts
}

export type { NoteEvent }
