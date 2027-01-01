import { readFileSync } from 'node:fs'
import { checkEvidence, type EvidencePack } from '../src/domain/ledger.js'

const [file, keyFile] = process.argv.slice(2)
if (!file) {
  console.error('Usage: npm run verify-evidence -- handover.json [evidence-key.pem]')
  process.exit(2)
}
let problems: string[]
let sample = false
try {
  const pack = JSON.parse(readFileSync(file, 'utf8')) as EvidencePack
  sample = pack.sample === true
  problems = checkEvidence(pack, keyFile ? readFileSync(keyFile, 'utf8') : undefined)
} catch {
  problems = ['The file could not be read as an evidence pack.']
}
if (problems.length) {
  console.error(`NOT VALID\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
if (keyFile) console.log('VALID: nothing was changed, and the server with this key signed it.')
else console.log('INTACT, SIGNER NOT CHECKED: nothing was changed since it was signed, but anyone could have signed it.\nPass the key from the server\'s /evidence-key address as a second file to check that too.')
if (sample) console.log('This is sample data. One of the companies is made up.')
