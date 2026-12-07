import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { runCampaign, runConflictDemo } from '../lib/scenario.mjs'
import { verifyWitnessBundle } from '../lib/ledger.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const boardA = resolve(repoRoot, 'scenario/board-a.json')
const boardB = resolve(repoRoot, 'fixtures/board-b/scenario.json')

async function tempOut(name) {
  return mkdtemp(join(tmpdir(), `handover-${name}-`))
}

async function assertFile(path) {
  const info = await stat(path)
  assert.ok(info.isFile() && info.size > 0, `产物应存在且非空: ${path}`)
}

test('端到端 · 板17 安排一：真实台架写/断电/读回/重启并完成旧报告溯源与新测量资格', { timeout: 30000 }, async () => {
  const out = await tempOut('a-release')
  const result = await runCampaign({ descriptorPath: boardA, outDir: out, arrangement: 'release', doCut: true })
  assert.equal(result.ok, true, result.checks.filter(c => !c.ok).map(c => c.name).join(','))
  assert.ok(result.checks.every(c => c.ok))

  // 初始回退旧表，最终选择新两段布局
  assert.equal(result.steps.find(s => s.phase === 'boot').selection.selected, 'v1')
  assert.equal(result.migration.bootSelection.selected, 'v2')
  assert.deepEqual(result.migration.registerReadback, { layout: 2, active: 2, board: 17 })
  assert.deepEqual(result.migration.bootSelection.sourcePages, [2, 3])

  // 掉电演练真实发生：7 字节截断 + 重启 boot#2 + 恢复后 wear P2=2
  assert.equal(result.cutEvidence.writeReply.written, 7)
  assert.equal(result.cutEvidence.bootIdAfterPowerOn, 2)
  assert.deepEqual(result.migration.wear, [[2, 2], [3, 1]])

  // 同一 fresh 请求先缺口、后合格
  const broken = result.intakeRecords.find(r => r.id === 'fresh-broken')
  assert.equal(broken.intakeDisposition, 'gap')
  assert.equal(broken.gap.segmentIndex, 1)
  const live = result.qualifications.find(q => q.id === 'fresh-live')
  assert.equal(live.qualified, true)
  assert.equal(live.segmentIndex, 1)
  assert.equal(live.indication, 60.4)
  assert.equal(live.gate.tolerancePct, 0.2)

  // 跨段试件拒绝拼接，且含明确缺口
  const dossier = result.specimenDossiers.find(d => d.specimen === 'SP-09')
  assert.equal(dossier.merge.mergeable, false)
  assert.equal(dossier.merge.mergedMeasurement, null)
  assert.equal(dossier.declaredGaps.length, 1)

  // 旧报告可溯源到 P0 实际校准字节
  assert.equal(result.trace.calId, 'CAL-17-L1-G2')
  assert.equal(result.trace.reinterpretedIndication, 364.676)
  assert.match(result.trace.sourcePageSha256, /^[0-9a-f]{64}$/)

  // 台账链与产物
  assert.equal(result.ledgerVerify.ok, true)
  await assertFile(join(out, 'campaign.json'))
  await assertFile(join(out, 'ledger.jsonl'))
  await assertFile(join(out, 'page-dump.json'))
  const ledgerLines = (await readFile(join(out, 'ledger.jsonl'), 'utf8')).trim().split('\n')
  assert.ok(ledgerLines.length >= 15)
})

test('端到端 · 页面冲突实证：旧表副本占尾页导致第二段无位、重启回退 v1', { timeout: 30000 }, async () => {
  const out = await tempOut('conflict')
  const result = await runConflictDemo({ descriptorPath: boardA, outDir: out })
  assert.equal(result.ok, true, result.checks.filter(c => !c.ok).map(c => c.name).join(','))
  assert.equal(result.evidence.plannerEvaluation.blocked, true)
  assert.ok(result.evidence.plannerEvaluation.planAfterCopy.conflicts.some(c => c.segment === 1))
  assert.equal(result.evidence.bootSelection.selected, 'v1')
  assert.deepEqual(result.evidence.registerReadback, { layout: 1, active: 0, board: 17 })
  assert.equal(result.evidence.bootSelection.incompleteV2[0].missing.includes(1), true)
  await assertFile(join(out, 'conflict-demo.json'))
})

test('端到端 · 板17 安排二：独立见证包封存并可离线复核，迁移同样成功', { timeout: 30000 }, async () => {
  const out = await tempOut('a-witness')
  const result = await runCampaign({ descriptorPath: boardA, outDir: out, arrangement: 'witness', doCut: false })
  assert.equal(result.ok, true, result.checks.filter(c => !c.ok).map(c => c.name).join(','))
  assert.equal(result.witnessVerify.ok, true)
  const witnessPath = result.artifacts.witness
  await assertFile(witnessPath)
  const bundle = JSON.parse(await readFile(witnessPath, 'utf8'))
  const verified = verifyWitnessBundle(bundle)
  assert.equal(verified.ok, true, JSON.stringify(verified.errors))
  assert.equal(bundle.retainedParameters.sourcePageSha256, result.trace.sourcePageSha256)
  // 见证安排下迁移与新测量仍然成立
  assert.equal(result.migration.bootSelection.selected, 'v2')
  assert.equal(result.qualifications[0].qualified, true)
})

test('端到端 · 板42 新板号/新页面区域[1,2]/新代次可重复办理', { timeout: 30000 }, async () => {
  const out = await tempOut('b-repeat')
  const result = await runCampaign({ descriptorPath: boardB, outDir: out, arrangement: 'release', doCut: true })
  assert.equal(result.ok, true, result.checks.filter(c => !c.ok).map(c => c.name).join(','))
  assert.equal(result.board, 42)
  assert.deepEqual(result.migration.registerReadback, { layout: 2, active: 2, board: 42 })
  assert.deepEqual(result.migration.bootSelection.sourcePages, [1, 2])
  assert.equal(result.migration.bootSelection.generation, 2)
  // P1 预算 2：掉电写 + 完整重写恰好耗尽
  assert.deepEqual(result.migration.wear, [[1, 2], [2, 1]])
  const live = result.qualifications.find(q => q.id === 'b-fresh-live')
  assert.equal(live.segmentIndex, 1)
  assert.equal(live.indication, 52.7)
  assert.equal(result.trace.calId, 'CAL-42-L1-G1')
  assert.equal(result.trace.reinterpretedIndication, 201.3)
  const dossier = result.specimenDossiers.find(d => d.specimen === 'SP-42')
  assert.equal(dossier.merge.mergeable, false)
  assert.equal(result.ledgerVerify.ok, true)
})
