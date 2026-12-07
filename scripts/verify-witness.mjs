// 离线核验独立见证包：node scripts/verify-witness.mjs output/board17-witness/witness/WIT-17-G2.witness.json
import { readFile } from 'node:fs/promises'
import { verifyWitnessBundle } from '../lib/ledger.mjs'

const path = process.argv[2]
if (!path) {
  console.error('用法: node scripts/verify-witness.mjs <witness.json>')
  process.exit(2)
}
const bundle = JSON.parse(await readFile(path, 'utf8'))
const result = verifyWitnessBundle(bundle)
console.log(JSON.stringify({ path, witnessId: result.witnessId, ok: result.ok, errors: result.errors }, null, 2))
process.exit(result.ok ? 0 : 1)
