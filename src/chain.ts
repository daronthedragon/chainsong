/** The handful of block fields the music is built from. */
export interface BlockNote {
  number: number
  timestamp: number
  /** Base fee in gwei. Drives pitch. */
  baseFeeGwei: number
  /** Fraction of the gas limit consumed, 0..1. Drives loudness. */
  fullness: number
  txCount: number
  /** Blob gas used, if the chain has blobs. Drives a sub layer. */
  blobGasUsed: number
  /** Seconds since the previous block. Drives rhythm. */
  interval: number
}

export const PUBLIC_RPCS = [
  'https://eth.drpc.org',
  'https://ethereum-rpc.publicnode.com',
  'https://1rpc.io/eth',
] as const

interface RawBlock {
  number: string
  timestamp: string
  baseFeePerGas?: string
  gasUsed: string
  gasLimit: string
  transactions: string[]
  blobGasUsed?: string
}

const hex = (value: string | undefined): number => (value ? Number(BigInt(value)) : 0)

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`)
  const body = (await res.json()) as { result?: T; error?: { message: string } }
  if (body.error) throw new Error(body.error.message)
  if (body.result === undefined || body.result === null) throw new Error('empty result')
  return body.result
}

/** Batch getBlockByNumber calls into one HTTP round trip. */
async function rpcBatch(url: string, numbers: number[]): Promise<RawBlock[]> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      numbers.map((n, i) => ({
        jsonrpc: '2.0',
        id: i,
        method: 'eth_getBlockByNumber',
        params: [`0x${n.toString(16)}`, false],
      })),
    ),
  })
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`)
  const body = (await res.json()) as Array<{ id: number; result?: RawBlock; error?: { message: string } }>
  if (!Array.isArray(body)) throw new Error('batch response was not an array')

  const out: RawBlock[] = []
  for (const item of body.sort((a, b) => a.id - b.id)) {
    if (!item.result) throw new Error(item.error?.message ?? 'missing block in batch')
    out.push(item.result)
  }
  return out
}

export async function latestBlockNumber(endpoints: readonly string[]): Promise<number> {
  let lastError = 'no endpoints'
  for (const url of endpoints) {
    try {
      return hex(await rpc<string>(url, 'eth_blockNumber', []))
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  throw new Error(`Could not reach any RPC endpoint (${lastError})`)
}

/**
 * Fetch a contiguous range of blocks, batched, rotating endpoints on failure.
 * Public endpoints cap batch sizes, so chunks stay modest.
 */
export async function fetchBlocks(
  from: number,
  to: number,
  endpoints: readonly string[],
  onProgress?: (done: number, total: number) => void,
): Promise<BlockNote[]> {
  const CHUNK = 20
  const total = to - from + 1
  const raw: RawBlock[] = []

  for (let start = from; start <= to; start += CHUNK) {
    const numbers = Array.from({ length: Math.min(CHUNK, to - start + 1) }, (_, i) => start + i)

    let fetched: RawBlock[] | undefined
    let lastError = ''
    for (const url of endpoints) {
      try {
        fetched = await rpcBatch(url, numbers)
        break
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
      }
    }
    if (!fetched) throw new Error(`Every endpoint failed fetching blocks ${start}-${start + numbers.length - 1}: ${lastError}`)

    raw.push(...fetched)
    onProgress?.(raw.length, total)
  }

  // Interval needs the block before the first one, so one extra fetch.
  let previousTimestamp: number | undefined
  if (from > 0) {
    for (const url of endpoints) {
      try {
        const [prev] = await rpcBatch(url, [from - 1])
        previousTimestamp = prev ? hex(prev.timestamp) : undefined
        break
      } catch {
        // Not fatal: the first block just gets the median interval.
      }
    }
  }

  const notes: BlockNote[] = raw.map((b) => ({
    number: hex(b.number),
    timestamp: hex(b.timestamp),
    baseFeeGwei: hex(b.baseFeePerGas) / 1e9,
    fullness: hex(b.gasLimit) > 0 ? hex(b.gasUsed) / hex(b.gasLimit) : 0,
    txCount: b.transactions.length,
    blobGasUsed: hex(b.blobGasUsed),
    interval: 12,
  }))

  for (let i = 0; i < notes.length; i++) {
    const current = notes[i] as BlockNote
    const before = i === 0 ? previousTimestamp : notes[i - 1]?.timestamp
    if (before !== undefined) current.interval = Math.max(1, current.timestamp - before)
  }

  return notes
}
