import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import type { Handover, LedgerEvent } from './types.js'

const GENESIS = 'genesis'

type Unsealed = Omit<LedgerEvent, 'digest'>

/** Field order is fixed here, so the digest never depends on how an object was built. */
function canonical(handoverId: string, e: Unsealed): string {
  return JSON.stringify([handoverId, e.seq, e.at, e.side, e.company, e.actor, e.action, e.note, e.prev])
}

export function seal(
  handoverId: string,
  previous: Pick<LedgerEvent, 'seq' | 'digest'> | null,
  event: Omit<Unsealed, 'seq' | 'prev'>,
): LedgerEvent {
  const unsealed = { ...event, seq: (previous?.seq ?? 0) + 1, prev: previous?.digest ?? GENESIS }
  return { ...unsealed, digest: digest(canonical(handoverId, unsealed)) }
}

/** Returns the first broken position, or null when every link holds. */
export function firstBreak(handoverId: string, events: readonly LedgerEvent[]): number | null {
  let prev = GENESIS
  for (const [i, e] of events.entries()) {
    if (e.seq !== i + 1 || e.prev !== prev || e.digest !== digest(canonical(handoverId, e))) return i + 1
    prev = e.digest
  }
  return null
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export const EVIDENCE_FORMAT = 'access-relay/evidence@1'

export interface EvidencePack {
  format: typeof EVIDENCE_FORMAT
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

function packBytes(p: Omit<EvidencePack, 'signature'>): Buffer {
  const h = p.handover
  return Buffer.from(
    JSON.stringify([
      p.format, p.issuedAt, p.publicKey,
      [h.id, h.agencyId, h.clientId, h.agencyName, h.clientName, h.personName, h.system, h.accessLevel, h.reason, h.risk, h.dueOn, h.status, h.revision, h.grantRef, h.removalRef, h.createdAt],
      p.events.map((e) => e.digest),
    ]),
  )
}

export function issueEvidence(handover: Handover, events: LedgerEvent[], privatePem: string, now: number): EvidencePack {
  const { personId: _p, connectionId: _c, ...shown } = handover
  const unsigned = {
    format: EVIDENCE_FORMAT,
    issuedAt: new Date(now).toISOString(),
    handover: shown,
    events,
    publicKey: publicKeyOf(privatePem),
  } as const
  return { ...unsigned, signature: sign(null, packBytes(unsigned), createPrivateKey(privatePem)).toString('base64') }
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
    signed = verify(null, packBytes(unsigned), createPublicKey(pack.publicKey), Buffer.from(signature, 'base64'))
  } catch {
    signed = false
  }
  if (!signed) problems.push('The signature does not match the contents.')
  return problems
}
