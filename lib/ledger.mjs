// 可核查交接的审计台账：哈希链 JSONL + 独立见证包封存/核验。
import { createHash } from 'node:crypto'
import { applyV1 } from './calibration.mjs'

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

// 稳定序列化（键排序），用于哈希与封存。
// 语义与 JSON.stringify 对齐：对象中值为 undefined 的键省略（这样哈希在
// JSONL 落盘再解析后仍可重算验证）；数组中的 undefined 转为 null。
export function canonicalJson(value) {
  if (value === null) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(v => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`
  }
  const parts = []
  for (const k of Object.keys(value).sort()) {
    const v = value[k]
    if (v === undefined) continue
    parts.push(`${JSON.stringify(k)}:${canonicalJson(v)}`)
  }
  return `{${parts.join(',')}}`
}

export class HashChainLedger {
  constructor() {
    this.entries = []
    this.genesis = '0'.repeat(64)
  }

  append(kind, payload = {}, meta = {}) {
    const seq = this.entries.length + 1
    const prevHash = this.entries.length ? this.entries[this.entries.length - 1].hash : this.genesis
    const body = {
      seq,
      at: meta.at ?? null,
      board: meta.board ?? null,
      kind,
      payload,
    }
    const hash = sha256Hex(`${prevHash}|${canonicalJson(body)}`)
    const entry = { ...body, prevHash, hash }
    this.entries.push(entry)
    return entry
  }

  verify() {
    const errors = []
    let prev = this.genesis
    for (const entry of this.entries) {
      const { hash, prevHash, ...body } = entry
      if (prevHash !== prev) errors.push(`seq ${entry.seq}: prevHash 断链`)
      const expect = sha256Hex(`${prev}|${canonicalJson(body)}`)
      if (hash !== expect) errors.push(`seq ${entry.seq}: 哈希不匹配`)
      prev = hash
    }
    return { ok: errors.length === 0, count: this.entries.length, errors }
  }

  toJSON() {
    return { chain: 'sha256-hash-chain', genesis: this.genesis, count: this.entries.length, entries: this.entries }
  }

  toJsonl() {
    return this.entries.map(e => JSON.stringify(e)).join('\n') + '\n'
  }

  static fromJSON(json) {
    const ledger = new HashChainLedger()
    ledger.entries = json.entries ?? []
    return ledger
  }
}

const WITNESS_DOMAIN = 'synthetic-power-meter-witness/v1'

// 构造独立可复核见证包：自包含必要参数、原始页字节与重解释结果，
// 加域分离封存哈希。核验不依赖台架进程（台架退出后从原始镜像重启）。
export function buildWitnessBundle({ witnessId, board, calRecord, reportInterpretation, report, bootEvidence, policyNote }) {
  const pageBytesHex = calRecord.source?.bytesHex ?? null
  const bundle = {
    witnessId,
    domain: WITNESS_DOMAIN,
    kind: 'independent-calibration-witness',
    createdAtLogicalAt: calRecord.effectiveAt ?? null,
    board,
    retainedParameters: {
      calId: calRecord.calId,
      layout: calRecord.layout,
      generation: calRecord.generation,
      scope: calRecord.scope,
      effectiveAt: calRecord.effectiveAt,
      coeffs: calRecord.coeffs,
      affineCoeffs: calRecord.coeffs?.slice(0, 4),
      sourcePage: calRecord.source?.page ?? null,
      sourceOffset: calRecord.source?.offset ?? 0,
      sourceLength: calRecord.source?.length ?? 16,
      sourcePageSha256: calRecord.source?.sha256 ?? null,
      sourcePageBytesHex: pageBytesHex,
    },
    oldReport: {
      id: report.id,
      reportAt: report.reportAt,
      temperature: report.temperature,
      raw: report.raw,
    },
    reinterpretation: reportInterpretation,
    bootEvidence,
    policyNote,
  }
  bundle.seal = sealBundle(bundle)
  return bundle
}

export function sealBundle(bundle) {
  const { seal, ...unsigned } = bundle
  return sha256Hex(`${WITNESS_DOMAIN}|${canonicalJson(unsigned)}`)
}

export function verifyWitnessBundle(bundle) {
  const errors = []
  if (!bundle || bundle.domain !== WITNESS_DOMAIN) errors.push('见证包域标识不匹配')
  const expectedSeal = sealBundle(bundle)
  if (bundle.seal !== expectedSeal) errors.push('见证封存哈希不匹配（内容可能被改动）')
  const p = bundle.retainedParameters
  if (p?.sourcePageBytesHex) {
    const bytes = Buffer.from(p.sourcePageBytesHex, 'hex')
    if (sha256Hex(bytes) !== p.sourcePageSha256) errors.push('源页字节 SHA-256 不一致')
  }
  // 独立重算旧报告解释，核对包内重解释结果
  try {
    const coeffs = p.coeffs
    const recomputed = applyV1(bundle.oldReport.raw, coeffs)
    const stored = bundle.reinterpretation?.indication
    if (Math.abs(recomputed - stored) > 1e-9) {
      errors.push(`重算读数 ${recomputed} 与包内 ${stored} 不一致`)
    }
  } catch (error) {
    errors.push(`重算失败: ${error.message}`)
  }
  return { ok: errors.length === 0, errors, witnessId: bundle?.witnessId ?? null }
}
