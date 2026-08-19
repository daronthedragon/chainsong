import type { BlockNote } from './chain.js'

/**
 * The mapping from chain to sound.
 *
 * Everything here is a deliberate musical decision rather than a direct
 * readout, because a direct readout is noise. The goal is that the chain's
 * character comes through — a frantic hour sounds frantic, a quiet night
 * sounds quiet — while staying something a person will listen to twice.
 */
export interface Score {
  events: NoteEvent[]
  /** Seconds. */
  duration: number
  tempoBpm: number
  /** Which pentatonic key the piece settled in. */
  root: string
}

export interface NoteEvent {
  /** Seconds from the start of the piece. */
  at: number
  /** Seconds. */
  length: number
  frequency: number
  /** 0..1 */
  velocity: number
  voice: Voice
  blockNumber: number
}

export type Voice = 'lead' | 'pad' | 'bass' | 'blob' | 'hat'

export interface MappingOptions {
  /** Seconds per block in the rendering. 0.5 turns a 12s chain into 24x speed. */
  secondsPerBlock: number
  root: RootName
  scale: ScaleName
}

export type RootName = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B'
export type ScaleName = 'pentatonic' | 'dorian' | 'minor'

const ROOT_MIDI: Record<RootName, number> = { C: 60, D: 62, E: 64, F: 65, G: 67, A: 69, B: 71 }

/**
 * Scales expressed as semitone offsets. Pentatonic is the default because
 * any two notes from it sound fine together — the chain is not going to
 * resolve its dissonances for you.
 */
const SCALES: Record<ScaleName, number[]> = {
  pentatonic: [0, 2, 4, 7, 9],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
}

export const midiToHz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12)

/** Snap a continuous 0..1 value onto a scale degree across `octaves`. */
function quantize(t: number, root: number, scale: number[], octaves: number): number {
  const steps = scale.length * octaves
  const index = Math.min(steps - 1, Math.max(0, Math.floor(t * steps)))
  const octave = Math.floor(index / scale.length)
  return root + octave * 12 + (scale[index % scale.length] as number)
}

/**
 * Percentile rank of a value within a series. Used instead of min/max scaling
 * so one outlier block does not flatten every other block into silence.
 */
function rank(values: number[]): (v: number) => number {
  const sorted = [...values].sort((a, b) => a - b)
  return (v: number) => {
    if (sorted.length < 2) return 0.5
    let lo = 0
    let hi = sorted.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((sorted[mid] as number) < v) lo = mid + 1
      else hi = mid
    }
    return lo / (sorted.length - 1)
  }
}

const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)] ?? 0
}

export function compose(blocks: BlockNote[], opts: MappingOptions): Score {
  if (blocks.length === 0) return { events: [], duration: 0, tempoBpm: 0, root: opts.root }

  const root = ROOT_MIDI[opts.root]
  const scale = SCALES[opts.scale]

  const feeRank = rank(blocks.map((b) => b.baseFeeGwei))
  const txRank = rank(blocks.map((b) => b.txCount))
  const fullRank = rank(blocks.map((b) => b.fullness))
  const blobRank = rank(blocks.map((b) => b.blobGasUsed))
  const medianInterval = median(blocks.map((b) => b.interval))

  // An energy curve for the overall loudness: the rolling average of how
  // busy the chain has been over the last 6 blocks. Short enough that a
  // burst of activity is audible as a swell, long enough that one odd block
  // does not jolt the level.
  const energy = blocks.map((_, i) => {
    const window = blocks.slice(Math.max(0, i - 5), i + 1)
    return window.reduce((s, x) => s + (txRank(x.txCount) + fullRank(x.fullness)) / 2, 0) / window.length
  })

  const events: NoteEvent[] = []
  let clock = 0

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i] as BlockNote

    // Rhythm: a block that arrived late gets more room; a missed slot is a
    // rest you can actually hear. Clamped so a reorg-sized gap is a pause,
    // not a hole in the piece.
    const relative = Math.min(3, Math.max(0.5, b.interval / medianInterval))
    const beat = opts.secondsPerBlock * relative

    // Lead: base fee sets pitch. Ranked, so a quiet night still has a
    // melodic range rather than sitting on one low note. Fullness is
    // loudness: a full block lands hard, an empty one is a touch.
    const swell = 0.25 + 0.75 * (energy[i] as number)
    const leadMidi = quantize(feeRank(b.baseFeeGwei), root, scale, 2)
    // A nearly empty block is a rest. Silence is part of the rhythm.
    if (b.fullness > 0.05) events.push({
      at: clock,
      length: beat * 0.9,
      frequency: midiToHz(leadMidi),
      // Ranked so the quietest block in the range is actually quiet, then
      // scaled by the swell so a busy stretch lifts everything.
      velocity: (0.12 + 0.75 * fullRank(b.fullness)) * swell,
      voice: 'lead',
      blockNumber: b.number,
    })

    // Bass: one octave down, moving on a slower grid so it reads as ground
    // rather than doubling the melody. Changes every four blocks.
    if (i % 4 === 0) {
      const window = blocks.slice(i, i + 4)
      const avgFee = window.reduce((s, x) => s + feeRank(x.baseFeeGwei), 0) / window.length
      const bassMidi = quantize(avgFee, root - 24, scale, 1)
      events.push({
        at: clock,
        length: beat * 3.8,
        frequency: midiToHz(bassMidi),
        velocity: 0.5 * swell,
        voice: 'bass',
        blockNumber: b.number,
      })
    }

    // Pad: a sustained chord tone every eight blocks, pitched from how busy
    // the chain is. Gives the piece a floor that the lead sits on.
    if (i % 8 === 0) {
      const window = blocks.slice(i, i + 8)
      const avgTx = window.reduce((s, x) => s + txRank(x.txCount), 0) / window.length
      const padMidi = quantize(avgTx, root - 12, scale, 2)
      events.push({
        at: clock,
        length: beat * 8,
        frequency: midiToHz(padMidi),
        velocity: 0.1 + 0.18 * (energy[i] as number),
        voice: 'pad',
        blockNumber: b.number,
      })
    }

    // Blobs: a low pulse when a block carries rollup data. Since Dencun this
    // is where L2s live, and it gives the piece a second heartbeat.
    // Most blocks carry some blob data now, so a pulse on every one is a
    // drone. Only the heavier half get the thump, scaled by how heavy.
    const blobs = blobRank(b.blobGasUsed)
    if (b.blobGasUsed > 0 && blobs > 0.5) {
      events.push({
        at: clock,
        length: beat * 0.5,
        frequency: midiToHz(root - 36),
        velocity: (0.08 + 0.3 * (blobs - 0.5) * 2) * swell,
        voice: 'blob',
        blockNumber: b.number,
      })
    }

    // Hat: transaction count as a ticking subdivision. Busy blocks tick
    // faster. Keeps time audible even when the lead holds still.
    const ticks = 1 + Math.round(3 * txRank(b.txCount))
    for (let t = 0; t < ticks; t++) {
      events.push({
        at: clock + (beat * t) / ticks,
        length: 0.03,
        frequency: 0,
        velocity: (0.05 + 0.08 * txRank(b.txCount)) * swell,
        voice: 'hat',
        blockNumber: b.number,
      })
    }

    clock += beat
  }

  const tail = 2
  return {
    events,
    duration: clock + tail,
    tempoBpm: Math.round(60 / opts.secondsPerBlock),
    root: `${opts.root} ${opts.scale}`,
  }
}
