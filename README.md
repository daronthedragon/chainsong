<div align="center">

# chainsong

**A stretch of Ethereum, as a piece of music.**

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/Node-%E2%89%A520-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-16%20passing-brightgreen)](#development)
[![Zero dependencies](https://img.shields.io/badge/runtime%20deps-0-blueviolet)](package.json)
[![License](https://img.shields.io/badge/license-MIT-black)](LICENSE)

</div>

---

Every twelve seconds Ethereum produces a block, and every block has a shape: how much it cost to get in, how full it was, whether it arrived on time, how much rollup data it carried. Read three hundred of them in a row and there is a rhythm to it. A busy hour is not the same as a quiet night.

This turns that into sound. One block, one beat. Base fee is pitch, fullness is how hard the note lands, a missed slot is a rest you can hear, and the L2 blob traffic underneath is a second heartbeat.

<p align="center">
  <img src="assets/chainsong.svg" width="960"
       alt="Waveform of the rendered audio above two bar strips showing the base fee and block fullness of the 300 blocks it was built from, with a tick row marking which blocks carried blob data">
</p>

<sub>Blocks 25782494-25782793 on mainnet, rendered to 2.5 minutes. The waveform is the audio; the strips underneath are the chain data it was played from. You can see the fee spike near the end arrive as a swell.</sub>

**[▶ Listen to it (WAV, 13 MB)](assets/chainsong.wav)** — GitHub will not play audio inline, so download it or clone the repo.

## Quick start

No API keys. Reads blocks from public RPC endpoints.

```bash
git clone https://github.com/daronthedragon/chainsong.git
```

```bash
cd chainsong && npm install && npm run build && npm link
```

```bash
chainsong --last 300 -o tonight.wav --svg tonight.svg
```

Node 20+. No runtime dependencies — the synthesizer, the WAV encoder and the RPC client are all in the repo.

| Flag | Default | Meaning |
| :--- | :--- | :--- |
| `--last <n>` | `300` | The most recent n blocks |
| `--from <block> --to <block>` | — | An exact range instead |
| `--speed <seconds>` | `0.5` | Seconds of audio per block. 0.5 is 24x real time |
| `--root <note>` | `A` | C D E F G A B |
| `--scale <name>` | `pentatonic` | `pentatonic`, `dorian` or `minor` |
| `-o, --out <file>` | `chainsong.wav` | |
| `--svg <file>` | — | Also draw the waveform with the block data under it |
| `--rpc <url>` | public | Your own endpoint, repeatable |

A day of mainnet is about 7200 blocks; at the default speed that is an hour of audio. The cap is one day per run.

## The mapping

This is the whole project, really — everything else is plumbing. A direct readout of the numbers is noise; the job is choosing a mapping where the chain's character comes through and the result is still something a person would listen to twice.

| Chain | Sound | Why |
| :--- | :--- | :--- |
| Base fee | Lead pitch | The number everyone feels. High fees sing high. |
| Block fullness | Lead velocity | A full block lands hard. A near-empty block is a **rest**, not a quiet note. |
| Block interval | Beat length | A late block gets more room. A missed slot is audible space. |
| Transaction count | Hat subdivision | Busy blocks tick faster. Keeps time audible when the melody holds still. |
| Blob gas | Low pulse | Since Dencun, this is where the L2s live. Only the heavier half of blob blocks pulse — on every block it was a drone. |
| Rolling activity (6 blocks) | Overall swell | So the piece breathes with the chain instead of sitting at one level. |

Pitch is **quantized to a scale** — pentatonic by default, because any two notes from it sound fine together and the chain is not going to resolve its dissonances for you. Values are mapped by **percentile rank** within the range rather than min-max scaled, so one outlier block does not flatten every other block into silence, and a quiet night still has a melody rather than sitting on one low note.

Five voices, each a different timbre so they stay separable: a rounded lead (sine plus a touch of second harmonic), a detuned pad, a triangle bass that moves every four blocks, a pitch-dropping blob thump, and a noise hat. Everything is soft-limited with `tanh` rather than hard-clipped, because stacked voices will exceed 1.0 and a hard clip sounds like a torn speaker.

## Honest notes

**It reports what was there.** The first range I rendered was 300 blocks at half past two in the morning — uniformly half-full, fees flat within a few hundredths of a gwei. The audio had a dynamic range of 1.1x. It droned, and it was *right* to drone: that half-hour was boring. Measuring the rendered audio is what caught it, and is also what led to the rolling swell and the ranked velocities. The range in the image above was chosen by scanning three days for the window where fees moved most.

**Rendering is deterministic.** The same blocks always produce a byte-identical file, down to the noise in the hat, so a rendered piece is a reproducible artifact of a specific slice of chain history.

**Mono, 16-bit, 44.1 kHz.** It is a synthesizer you can read in an afternoon, not a DAW. Stereo, reverb and a richer instrument set would all make it prettier and are all out of scope.

## Development

```bash
npm test
```

16 tests on the mapping and the synth: one note per block in order, every pitched note on the chosen scale, higher fee is higher pitch, fuller is louder, empty is a rest, late is a longer beat, absurd intervals are clamped, blob pulses only on the heavy half, determinism end to end, and a WAV header a decoder will accept.

```bash
npm run typecheck
npm run build
```

## License

MIT
