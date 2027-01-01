import { readFileSync } from 'node:fs'
import { checkEvidence, type EvidencePack } from '../src/domain/ledger.js'

const [file, keyFile] = process.argv.slice(2)
if (!file) {
  console.error('Usage: npm run verify-evidence -- handover.json [evidence-key.pem]')
  process.exit(2)
}
let problems: string[]
try {
  problems = checkEvidence(JSON.parse(readFileSync(file, 'utf8')) as EvidencePack, keyFile ? readFileSync(keyFile, 'utf8') : undefined)
} catch {
  problems = ['The file could not be read as an evidence pack.']
}
if (problems.length) {
  console.error(`NOT VALID\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log('VALID: every record is in place and the signature matches.')
if (!keyFile) console.log('To confirm which server signed it, pass the key from its /evidence-key address as a second file.')
