#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import { fetchBlocks, latestBlockNumber, PUBLIC_RPCS, type BlockNote } from './chain.js'
import { compose, type RootName, type ScaleName } from './music.js'
import { encodeWav, render, voiceCounts } from './synth.js'
import { renderWaveformSvg } from './waveform.js'

const USAGE = `
  chainsong — turn a stretch of Ethereum into music

  Usage
    chainsong [options]

  Range (pick one)
    --last <n>              the most recent n blocks       (default 300)
    --from <block> --to <block>

  Sound
    --speed <seconds>       seconds of audio per block     (default 0.5)
    --root <note>           C D E F G A B                  (default A)
    --scale <name>          pentatonic | dorian | minor    (default pentatonic)

  Output
    -o, --out <file.wav>    (default chainsong.wav)
    --svg <file.svg>        also draw the waveform + block data
    --rpc <url>             RPC endpoint, repeatable
    -h, --help

  A day of mainnet is ~7200 blocks. At --speed 0.5 that is an hour of audio;
  --last 300 at the default speed is two and a half minutes.
`

interface Args {
  last?: number
  from?: number
  to?: number
  speed: number
  root: RootName
  scale: ScaleName
  out: string
  svg?: string
  endpoints: string[]
}

function parseArgs(argv: string[]): Args {
  const values = new Map<string, string>()
  const endpoints: string[] = []

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] as string
    if (token === '-h' || token === '--help') throw new Error(USAGE.trim())
    if (!token.startsWith('-')) throw new Error(`Unexpected argument "${token}"\n${USAGE}`)

    const body = token.replace(/^--?/, '')
    const eq = body.indexOf('=')
    let name = body
    let value: string | undefined
    if (eq >= 0) {
      name = body.slice(0, eq)
      value = body.slice(eq + 1)
    } else {
      value = argv[i + 1]
      if (value === undefined || value.startsWith('-')) throw new Error(`--${name} needs a value`)
      i++
    }
    if (name === 'rpc') endpoints.push(value)
    else values.set(name === 'o' ? 'out' : name, value)
  }

  const int = (name: string): number | undefined => {
    const raw = values.get(name)
    if (raw === undefined) return undefined
    if (!/^\d+$/.test(raw)) throw new Error(`--${name} must be a whole number, got "${raw}"`)
    return Number(raw)
  }

  const speed = Number(values.get('speed') ?? 0.5)
  if (!Number.isFinite(speed) || speed <= 0 || speed > 10) {
    throw new Error('--speed must be a number of seconds between 0 and 10')
  }

  const root = (values.get('root') ?? 'A').toUpperCase() as RootName
  if (!'CDEFGAB'.includes(root) || root.length !== 1) throw new Error(`--root must be one of C D E F G A B`)

  const scale = (values.get('scale') ?? 'pentatonic') as ScaleName
  if (!['pentatonic', 'dorian', 'minor'].includes(scale)) {
    throw new Error('--scale must be pentatonic, dorian or minor')
  }

  const from = int('from')
  const to = int('to')
  if ((from === undefined) !== (to === undefined)) throw new Error('--from and --to go together')
  if (from !== undefined && to !== undefined && to < from) throw new Error('--to must not be before --from')

  const last = int('last')
  if (last !== undefined && last < 1) throw new Error('--last must be at least 1')

  const span = from !== undefined && to !== undefined ? to - from + 1 : (last ?? 300)
  if (span > 7200) throw new Error(`${span} blocks is more than a day. Cap is 7200 per run.`)

  return {
    last: from === undefined ? (last ?? 300) : undefined,
    from,
    to,
    speed,
    root,
    scale,
    out: values.get('out') ?? 'chainsong.wav',
    svg: values.get('svg'),
    endpoints: endpoints.length ? endpoints : [...PUBLIC_RPCS],
  }
}

function summarise(blocks: BlockNote[]): string {
  const fees = blocks.map((b) => b.baseFeeGwei)
  const lo = Math.min(...fees).toFixed(2)
  const hi = Math.max(...fees).toFixed(2)
  const full = Math.round((blocks.reduce((s, b) => s + b.fullness, 0) / blocks.length) * 100)
  const blobs = blocks.filter((b) => b.blobGasUsed > 0).length
  const gaps = blocks.filter((b) => b.interval > 12).length
  return (
    `  base fee ${lo}-${hi} gwei | ${full}% full on average | ` +
    `${blobs} blocks carry blobs | ${gaps} missed slot${gaps === 1 ? '' : 's'}`
  )
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const log = (s: string) => process.stderr.write(s + '\n')

  let from = args.from
  let to = args.to
  if (from === undefined || to === undefined) {
    const head = await latestBlockNumber(args.endpoints)
    to = head - 1 // the very latest block is sometimes still settling
    from = Math.max(0, to - (args.last as number) + 1)
  }

  log(`fetching blocks ${from}-${to}…`)
  const blocks = await fetchBlocks(from, to, args.endpoints, (done, total) => {
    if (done % 100 === 0 || done === total) process.stderr.write(`\r  ${done}/${total}`)
  })
  process.stderr.write('\n')
  log(summarise(blocks))

  const score = compose(blocks, { secondsPerBlock: args.speed, root: args.root, scale: args.scale })
  log(`composed ${score.events.length} notes, ${(score.duration / 60).toFixed(1)} minutes, ${score.root}`)

  const samples = render(score)
  await writeFile(args.out, encodeWav(samples))
  const counts = voiceCounts(score)
  log(
    `wrote ${args.out}  (lead ${counts.lead} | bass ${counts.bass} | pad ${counts.pad} | blob ${counts.blob} | hat ${counts.hat})`,
  )

  if (args.svg) {
    const title = `chainsong | blocks ${from}-${to}`
    await writeFile(args.svg, renderWaveformSvg(samples, score, blocks, title) + '\n')
    log(`wrote ${args.svg}`)
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`\n${err instanceof Error ? err.message : String(err)}\n\n`)
  process.exit(1)
})
