import assert from 'node:assert/strict'
import test from 'node:test'
import type { BlockNote } from './chain.js'
import { compose, midiToHz } from './music.js'
import { encodeWav, render, SAMPLE_RATE } from './synth.js'

/** A block with sensible defaults, overridable per test. */
function block(over: Partial<BlockNote> & { number: number }): BlockNote {
  return {
    timestamp: 1_700_000_000 + over.number * 12,
    baseFeeGwei: 10,
    fullness: 0.5,
    txCount: 150,
    blobGasUsed: 0,
    interval: 12,
    ...over,
  }
}

const run = (blocks: BlockNote[]) =>
  compose(blocks, { secondsPerBlock: 0.5, root: 'A', scale: 'pentatonic' })

const PENTATONIC_A = new Set([0, 2, 4, 7, 9].map((s) => (69 + s) % 12))
const hzToMidi = (hz: number): number => Math.round(69 + 12 * Math.log2(hz / 440))

// -------------------------------------------------------------- mapping

test('one lead note per block, in block order', () => {
  const blocks = Array.from({ length: 10 }, (_, i) => block({ number: i }))
  const leads = run(blocks).events.filter((e) => e.voice === 'lead')
  assert.equal(leads.length, 10)
  assert.deepEqual(
    leads.map((e) => e.blockNumber),
    blocks.map((b) => b.number),
  )
  for (let i = 1; i < leads.length; i++) {
    assert.ok((leads[i]?.at ?? 0) > (leads[i - 1]?.at ?? 0), 'events must advance in time')
  }
})

test('every pitched note lands on the chosen scale', () => {
  // Spread fees widely so the whole melodic range is exercised.
  const blocks = Array.from({ length: 40 }, (_, i) => block({ number: i, baseFeeGwei: 1 + i * 3 }))
  const pitched = run(blocks).events.filter((e) => e.frequency > 0)
  assert.ok(pitched.length > 40)
  for (const ev of pitched) {
    const pc = ((hzToMidi(ev.frequency) % 12) + 12) % 12
    assert.ok(PENTATONIC_A.has(pc), `pitch class ${pc} is off the A pentatonic scale`)
  }
})

test('higher base fee means higher lead pitch', () => {
  const blocks = Array.from({ length: 30 }, (_, i) => block({ number: i, baseFeeGwei: 1 + i * 2 }))
  const leads = run(blocks).events.filter((e) => e.voice === 'lead')
  const first = leads[0]?.frequency ?? 0
  const last = leads[leads.length - 1]?.frequency ?? 0
  assert.ok(last > first, `expected rising pitch, got ${first.toFixed(1)} -> ${last.toFixed(1)}`)
})

test('a fuller block is a louder lead note, all else equal', () => {
  // Hold fee and tx count fixed so only fullness moves the velocity.
  const blocks = Array.from({ length: 20 }, (_, i) => block({ number: i, fullness: 0.05 + (i / 19) * 0.95 }))
  const leads = run(blocks).events.filter((e) => e.voice === 'lead')
  // Fullness ranking is monotone, so velocities must be non-decreasing.
  for (let i = 1; i < leads.length; i++) {
    assert.ok((leads[i]?.velocity ?? 0) >= (leads[i - 1]?.velocity ?? 0) - 1e-9)
  }
})

test('a nearly empty block is a rest, not a note', () => {
  const blocks = [
    block({ number: 1, fullness: 0.5 }),
    block({ number: 2, fullness: 0.01 }),
    block({ number: 3, fullness: 0.5 }),
  ]
  const leads = run(blocks).events.filter((e) => e.voice === 'lead')
  assert.deepEqual(
    leads.map((e) => e.blockNumber),
    [1, 3],
  )
})

test('a late block stretches the beat, a missed slot is audible space', () => {
  const blocks = [
    block({ number: 1, interval: 12 }),
    block({ number: 2, interval: 12 }),
    block({ number: 3, interval: 24 }), // one missed slot
    block({ number: 4, interval: 12 }),
  ]
  const leads = run(blocks).events.filter((e) => e.voice === 'lead')
  const gap = (i: number) => (leads[i + 1]?.at ?? 0) - (leads[i]?.at ?? 0)
  assert.ok(gap(2) > gap(1) * 1.5, 'the beat after a missed slot should be noticeably longer')
})

test('an absurd interval is clamped so the piece never has a hole', () => {
  const blocks = [block({ number: 1 }), block({ number: 2, interval: 3600 }), block({ number: 3 })]
  const leads = run(blocks).events.filter((e) => e.voice === 'lead')
  const gap = (leads[2]?.at ?? 0) - (leads[1]?.at ?? 0)
  assert.ok(gap <= 0.5 * 3 + 1e-9, `gap of ${gap}s is not clamped`)
})

test('blob pulses only fire on the heavier blob blocks', () => {
  const blocks = Array.from({ length: 20 }, (_, i) => block({ number: i, blobGasUsed: i * 131_072 }))
  const blobs = run(blocks).events.filter((e) => e.voice === 'blob')
  assert.ok(blobs.length > 0, 'heavy blob blocks must pulse')
  assert.ok(blobs.length < 20, 'not every blob block should pulse, or it drones')
  assert.ok(blobs.every((e) => e.blockNumber >= 10), 'the light half should stay silent')
})

test('no blobs at all produces no blob voice', () => {
  const blocks = Array.from({ length: 10 }, (_, i) => block({ number: i }))
  assert.equal(run(blocks).events.filter((e) => e.voice === 'blob').length, 0)
})

test('the same blocks always compose the same score', () => {
  const blocks = Array.from({ length: 25 }, (_, i) => block({ number: i, baseFeeGwei: 5 + (i % 7) }))
  assert.deepEqual(run(blocks), run(blocks))
})

test('an empty range composes to silence without throwing', () => {
  const score = run([])
  assert.equal(score.events.length, 0)
  assert.equal(score.duration, 0)
})

// ----------------------------------------------------------------- synth

test('renders a buffer of the right length with no clipping', () => {
  const blocks = Array.from({ length: 12 }, (_, i) => block({ number: i, fullness: 1, txCount: 1000 }))
  const score = run(blocks)
  const samples = render(score)
  assert.equal(samples.length, Math.ceil(score.duration * SAMPLE_RATE))
  let peak = 0
  for (const s of samples) peak = Math.max(peak, Math.abs(s))
  assert.ok(peak <= 0.9 + 1e-6, `peak ${peak} exceeds headroom`)
  assert.ok(peak > 0.5, 'full blocks should be clearly audible')
})

test('rendering is deterministic, including the noise voice', () => {
  const blocks = Array.from({ length: 8 }, (_, i) => block({ number: i }))
  const a = render(run(blocks))
  const b = render(run(blocks))
  assert.deepEqual(Array.from(a.subarray(0, 2000)), Array.from(b.subarray(0, 2000)))
})

test('writes a valid 16-bit mono WAV header', () => {
  const samples = new Float32Array(SAMPLE_RATE) // one second
  const wav = encodeWav(samples)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt16LE(22), 1, 'mono')
  assert.equal(wav.readUInt32LE(24), SAMPLE_RATE)
  assert.equal(wav.readUInt16LE(34), 16, 'bits per sample')
  assert.equal(wav.readUInt32LE(40), SAMPLE_RATE * 2, 'data chunk size')
  assert.equal(wav.length, 44 + SAMPLE_RATE * 2)
})

test('WAV encoding clamps out-of-range samples instead of wrapping', () => {
  const wav = encodeWav(new Float32Array([2, -2, 0.5]))
  assert.equal(wav.readInt16LE(44), 32767)
  assert.equal(wav.readInt16LE(46), -32767)
  assert.equal(wav.readInt16LE(48), Math.round(0.5 * 32767))
})

test('midiToHz pins A4 to 440', () => {
  assert.equal(midiToHz(69), 440)
  assert.ok(Math.abs(midiToHz(81) - 880) < 1e-9)
})
