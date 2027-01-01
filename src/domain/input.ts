import { badInput } from './errors.js'
import { MAX_DAYS } from './handover.js'

type Body = Record<string, unknown>

export function asBody(value: unknown): Body {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badInput('Send a JSON object.')
  return value as Body
}

export function text(body: Body, field: string, label: string, max: number): string {
  const value = body[field]
  if (typeof value !== 'string') throw badInput(`${label} is required.`)
  const trimmed = value.trim()
  if (!trimmed) throw badInput(`${label} is required.`)
  if (trimmed.length > max) throw badInput(`${label} can have at most ${max} characters.`)
  if (/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(trimmed)) throw badInput(`${label} contains characters that are not allowed.`)
  return trimmed
}

export function oneOf<T extends string>(body: Body, field: string, label: string, options: readonly T[]): T {
  const value = body[field]
  const match = options.find((o) => o === value)
  if (!match) throw badInput(`${label} must be one of: ${options.join(', ')}.`)
  return match
}

export function whole(body: Body, field: string, label: string): number {
  const value = body[field]
  if (!Number.isSafeInteger(value)) throw badInput(`${label} must be a whole number.`)
  return value as number
}

export function email(body: Body, field: string): string {
  const value = text(body, field, 'Work email', 254).toLowerCase()
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(value)) throw badInput('Enter a complete email address.')
  return value
}

/** The last moment the access may be used. Accepts an ISO date-time. */
export function endDate(body: Body, field: string, now: number): string {
  const at = Date.parse(text(body, field, 'End date', 40))
  if (!Number.isFinite(at)) throw badInput('Enter a valid end date.')
  if (at <= now) throw badInput('The end date has to be in the future.')
  if (at - now > MAX_DAYS * 86_400_000) throw badInput(`Access can last ${MAX_DAYS} days at most.`)
  return new Date(at).toISOString()
}

const SECRET_HINT = /\b(password|passwd|pwd|secret|api[_ -]?key|token)\b\s*(is|[:=])\s*\S+/i

/** Free text that ends up in the permanent record. Refuses what looks like a pasted credential. */
export function note(body: Body, field: string, label: string): string {
  const value = text(body, field, label, 240)
  if (SECRET_HINT.test(value)) throw badInput(`${label} looks like it contains a password or key. Never put credentials here.`)
  return value
}

export function uuid(value: unknown, what: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw badInput(`${what} is not valid.`)
  return value.toLowerCase()
}
