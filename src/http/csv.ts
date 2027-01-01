import type { HandoverView } from '../db/store.js'

/** Quotes every cell, and stops a spreadsheet from running text that looks like a formula. */
export function csvCell(value: string): string {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}

const COLUMNS: [string, (h: HandoverView) => string][] = [
  ['Person', (h) => h.personName],
  ['Agency', (h) => h.agencyName],
  ['Client', (h) => h.clientName],
  ['System', (h) => h.system],
  ['Access', (h) => h.accessLevel],
  ['Reason', (h) => h.reason],
  ['Risk', (h) => h.risk],
  ['Status', (h) => h.status],
  ['Ends', (h) => h.dueOn],
  ['Overdue', (h) => (h.overdue ? 'yes' : 'no')],
  ['Switched on', (h) => h.grantRef ?? ''],
  ['Removed', (h) => h.removalRef ?? ''],
]

export function toCsv(rows: HandoverView[]): string {
  const lines = [COLUMNS.map(([title]) => csvCell(title)), ...rows.map((h) => COLUMNS.map(([, read]) => csvCell(read(h))))]
  return '\ufeff' + lines.map((l) => l.join(',')).join('\r\n') + '\r\n'
}
