// 独立核验 output/ 交接包：
//   - 各战役 ledger.jsonl 的 SHA-256 哈希链
//   - witness/*.witness.json 的封存与重算
//   - handover.json 中各战役 ok 与 overallOk
// 用法：node scripts/verify-artifacts.mjs [outputDir]
import { readFile, readdir, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { HashChainLedger, verifyWitnessBundle } from '../lib/ledger.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, process.argv[2] ?? 'output')
let failures = 0
const ok = (name, condition, detail = '') => {
  console.log(`${condition ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!condition) failures += 1
}

async function exists(path) {
  try { await stat(path); return true } catch { return false }
}

// 1) handover.json 总判定
const handoverPath = resolve(outDir, 'handover.json')
if (await exists(handoverPath)) {
  const agg = JSON.parse(await readFile(handoverPath, 'utf8'))
  ok('handover.json overallOk', agg.overallOk === true, `runs=${agg.runs.length}`)
  for (const run of agg.runs) {
    ok(`战役 ${run.key} 结果`, run.ok === true, run.error ?? `${run.result?.checks?.length ?? 0} 断言`)
  }
} else {
  ok('handover.json 存在', false, handoverPath)
}

// 2) 所有 ledger.jsonl 哈希链
const entries = await readdir(outDir).catch(() => [])
for (const dir of entries) {
  const ledgerPath = resolve(outDir, dir, 'ledger.jsonl')
  if (!(await exists(ledgerPath))) continue
  const lines = (await readFile(ledgerPath, 'utf8')).trim().split('\n').filter(Boolean)
  const records = lines.map(line => JSON.parse(line))
  const ledger = HashChainLedger.fromJSON({ entries: records })
  const verify = ledger.verify()
  ok(`哈希链 ${dir}/ledger.jsonl（${records.length} 条）`, verify.ok, verify.errors.join('; '))
}

// 3) 见证包
async function walkWitness(dir) {
  const found = []
  for (const name of await readdir(dir).catch(() => [])) {
    const path = resolve(dir, name)
    const st = await stat(path)
    if (st.isDirectory()) found.push(...await walkWitness(path))
    else if (name.endsWith('.witness.json')) found.push(path)
  }
  return found
}
for (const witnessPath of await walkWitness(outDir)) {
  const bundle = JSON.parse(await readFile(witnessPath, 'utf8'))
  const result = verifyWitnessBundle(bundle)
  ok(`见证包 ${bundle.witnessId ?? witnessPath}`, result.ok, result.errors.join('; '))
}

console.log(`\n${failures === 0 ? '✅ 交接包核验通过' : `❌ ${failures} 项核验失败`}`)
process.exit(failures === 0 ? 0 : 1)
