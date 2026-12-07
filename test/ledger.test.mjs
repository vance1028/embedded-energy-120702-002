import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  HashChainLedger, sha256Hex, canonicalJson,
  buildWitnessBundle, verifyWitnessBundle, sealBundle,
} from '../lib/ledger.mjs'

test('哈希链台账追加、校验与篡改检测', () => {
  const ledger = new HashChainLedger()
  ledger.append('calibration-record', { calId: 'CAL-17-L1-G2' }, { board: 17, at: 17 })
  ledger.append('old-params-receipt', { receiptId: 'R1' }, { board: 17 })
  ledger.append('release-old-table', { released: true }, { board: 17 })
  assert.equal(ledger.verify().ok, true)
  assert.equal(ledger.entries.length, 3)
  assert.match(ledger.toJsonl(), /"hash":"/)
  // 篡改中间一条 payload
  ledger.entries[1].payload.receiptId = 'FORGED'
  const verified = ledger.verify()
  assert.equal(verified.ok, false)
  assert.ok(verified.errors.length >= 1)
})

test('台账写入 JSONL 再解析后哈希链仍可独立验证（undefined 字段不破坏往返）', () => {
  const ledger = new HashChainLedger()
  ledger.append('measurement-qualified', {
    id: 'fresh-live', board: undefined, requestId: 'fresh', indication: 60.4,
    gate: { pass: true }, maybeMissing: undefined,
  }, { board: 17, at: 45 })
  ledger.append('traceability', { reportId: 17 }, { board: 17 })
  const jsonl = ledger.toJsonl()
  const records = jsonl.trim().split('\n').map(line => JSON.parse(line))
  const reloaded = HashChainLedger.fromJSON({ entries: records })
  const verify = reloaded.verify()
  assert.equal(verify.ok, true, verify.errors.join('; '))
})

test('canonicalJson 键序无关且稳定', () => {
  assert.equal(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }))
  assert.equal(sha256Hex('abc'), sha256Hex(Buffer.from('abc')))
})

function sampleBundle() {
  const pageHex = '1101022827221505070800000b0c0d0e'
  const calRecord = {
    calId: 'CAL-17-L1-G2', board: 17, layout: 1, generation: 2,
    scope: [18, 30], effectiveAt: 17,
    source: { page: 0, offset: 0, length: 16, sha256: sha256Hex(Buffer.from(pageHex, 'hex')), bytesHex: pageHex },
    coeffs: [40, 39, 34, 21, 5, 7, 8, 0],
  }
  const report = { id: 17, board: 17, temperature: 22, raw: [4096, 4224], reportAt: 29 }
  const interpretation = { indication: 364.676 }
  return buildWitnessBundle({
    witnessId: 'WIT-17-G2', board: 17, calRecord, reportInterpretation: interpretation,
    report, bootEvidence: { bootId: 1 }, policyNote: 'test',
  })
}

test('见证包封存、离线核验通过且可重算旧报告值', () => {
  const bundle = sampleBundle()
  assert.match(bundle.seal, /^[0-9a-f]{64}$/)
  const result = verifyWitnessBundle(bundle)
  assert.equal(result.ok, true, JSON.stringify(result.errors))
})

test('见证包被改动后核验失败（封存与字节哈希双重保护）', () => {
  const bundle = sampleBundle()
  bundle.oldReport.raw[0] = 9999
  assert.equal(verifyWitnessBundle(bundle).ok, false)

  const bundle2 = sampleBundle()
  bundle2.retainedParameters.sourcePageBytesHex = '00'.repeat(16)
  // 重算 seal 也无法绕过源页哈希一致性
  bundle2.seal = sealBundle(bundle2)
  const result2 = verifyWitnessBundle(bundle2)
  assert.equal(result2.ok, false)
  assert.ok(result2.errors.some(e => /源页字节/.test(e)))
})
