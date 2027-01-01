import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import type { Handover, LedgerEvent } from './types.js'

const GENESIS = 'genesis'

type Unsealed = Omit<LedgerEvent, 'digest'>

/** JSON with sorted keys, so the same content always gives the same text. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  )
}

const digestOf = (handoverId: string, event: Unsealed) => createHash('sha256').update(canonical({ handoverId, event })).digest('hex')

export function seal(
  handoverId: string,
  previous: Pick<LedgerEvent, 'seq' | 'digest'> | null,
  event: Omit<Unsealed, 'seq' | 'prev'>,
): LedgerEvent {
  const unsealed = { ...event, seq: (previous?.seq ?? 0) + 1, prev: previous?.digest ?? GENESIS }
  return { ...unsealed, digest: digestOf(handoverId, unsealed) }
}

/** Returns the first broken position, or null when every link holds. */
export function firstBreak(handoverId: string, events: readonly LedgerEvent[]): number | null {
  let prev = GENESIS
  for (const [i, { digest, ...event }] of events.entries()) {
    if (event.seq !== i + 1 || event.prev !== prev || digest !== digestOf(handoverId, event)) return i + 1
    prev = digest
  }
  return null
}

export const EVIDENCE_FORMAT = 'access-relay/evidence@2'

export interface EvidencePack {
  format: typeof EVIDENCE_FORMAT
  /** True when one of the companies is made-up sample data. */
  sample: boolean
  issuedAt: string
  handover: Omit<Handover, 'personId' | 'connectionId'>
  events: LedgerEvent[]
  publicKey: string
  signature: string
}

export function newSigningKey(): string {
  return generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
}

export function publicKeyOf(privatePem: string): string {
  return createPublicKey(createPrivateKey(privatePem)).export({ type: 'spki', format: 'pem' }).toString()
}

/** The signature covers the whole file, so a field that was added later breaks it too. */
export function issueEvidence(input: { handover: Handover; events: LedgerEvent[]; sample: boolean; privatePem: string; now: number }): EvidencePack {
  const { personId: _p, connectionId: _c, ...shown } = input.handover
  const unsigned = {
    format: EVIDENCE_FORMAT,
    sample: input.sample,
    issuedAt: new Date(input.now).toISOString(),
    handover: shown,
    events: input.events,
    publicKey: publicKeyOf(input.privatePem),
  } as const
  return { ...unsigned, signature: sign(null, Buffer.from(canonical(unsigned)), createPrivateKey(input.privatePem)).toString('base64') }
}

/** Lists everything wrong with a pack. An empty list means it checks out. */
export function checkEvidence(pack: EvidencePack, trustedPublicKey?: string): string[] {
  const problems: string[] = []
  if (pack.format !== EVIDENCE_FORMAT) return ['This file is not an Access Relay evidence pack.']
  const broken = firstBreak(pack.handover.id, pack.events)
  if (broken !== null) problems.push(`Record ${broken} was changed, removed or reordered.`)
  if (pack.events.length !== pack.handover.revision) problems.push('The number of records does not match the handover.')
  if (trustedPublicKey && trustedPublicKey.trim() !== pack.publicKey.trim()) {
    problems.push('The pack was signed by a different Access Relay server.')
  }
  const { signature, ...unsigned } = pack
  let signed = false
  try {
    signed = verify(null, Buffer.from(canonical(unsigned)), createPublicKey(pack.publicKey), Buffer.from(signature, 'base64'))
  } catch {
    signed = false
  }
  if (!signed) problems.push('The signature does not match the contents.')
  return problems
}
