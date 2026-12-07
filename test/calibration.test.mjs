import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyV1, applyV2Segment, selectSegment, evaluateGate,
  reinterpretOldReport, qualifyNewMeasurement, classifyIntake, evaluateSpecimenMerge,
  PRECISION_CLASSES,
} from '../lib/calibration.mjs'

const boardASegments = [
  { index: 0, label: '低温段', range: [18, 34], coeffs: [20, 18, 14, 10] },
  { index: 1, label: '高温段', range: [35, 53], coeffs: [6, 7, 4, 9] },
]
const oldCal = {
  calId: 'CAL-17-L1-G2', board: 17, layout: 1, generation: 2,
  scope: [18, 30], effectiveAt: 17,
  source: { page: 0, sha256: 'x' },
  coeffs: [40, 39, 34, 21, 5, 7, 8, 0],
}
const oldReport = { id: 17, board: 17, temperature: 22, raw: [4096, 4224], reportAt: 29 }

test('旧报告按 P0 实际系数重算为确定值 364.676', () => {
  const value = applyV1(oldReport.raw, oldCal.coeffs)
  assert.equal(value, 364.676)
  const interpreted = reinterpretOldReport(oldReport, oldCal)
  assert.equal(interpreted.indication, 364.676)
  assert.deepEqual(interpreted.coeffsUsed, [40, 39, 34, 21])
  assert.deepEqual(interpreted.driftReservedIgnored, [5, 7, 8, 0])
  assert.equal(interpreted.calibration.effectiveAt, 17)
})

test('新段换算手算：T41 选段1 得 60.4；T19 选段0 得 172.38', () => {
  assert.equal(selectSegment(boardASegments, 41).index, 1)
  assert.equal(selectSegment(boardASegments, 35).index, 1)
  assert.equal(selectSegment(boardASegments, 34).index, 0)
  assert.equal(selectSegment(boardASegments, 19).index, 0)
  assert.equal(selectSegment(boardASegments, 99), null)
  assert.equal(applyV2Segment([4210, 4320], [6, 7, 4, 9]), 60.4)
  assert.equal(applyV2Segment([4080, 4210], [20, 18, 14, 10]), 172.38)
})

test('精度闸门：新等级 ±0.2% 严格，旧等级 ±0.8% 宽', () => {
  const pass = evaluateGate(60.4, 60.4, 2)
  assert.equal(pass.pass, true)
  assert.equal(pass.errorPct, 0)
  const near = evaluateGate(60.5, 60.4, 2) // +0.1656% < 0.2%
  assert.equal(near.pass, true)
  const beyond = evaluateGate(61.0, 60.4, 2) // +0.993%
  assert.equal(beyond.pass, false)
  // 60.7 相对 60.4 偏差 +0.497%：不满足新等级 ±0.2%，但满足旧等级 ±0.8%
  // —— 这正是“不能沿用旧精度假装新版通过”的数值背景
  assert.equal(evaluateGate(60.7, 60.4, 2).pass, false)
  assert.equal(evaluateGate(60.7, 60.4, 1).pass, true)
  assert.equal(PRECISION_CLASSES[2].tolerancePct < PRECISION_CLASSES[1].tolerancePct, true)
})

test('新版测量资格必须记录段并按新等级判定；错段会显著失配', () => {
  const ok = qualifyNewMeasurement({
    id: 'fresh', at: 45, board: 17, temperature: 41, raw: [4210, 4320],
    segments: boardASegments, reference: 60.4,
  })
  assert.equal(ok.qualified, true)
  assert.equal(ok.segmentIndex, 1)
  assert.equal(ok.gate.precisionClass, 2)
  // 若错误地用段0 系数解释 T41 同一原始读数，结果 176.4，对标准 60.4 严重超差
  const wrong = qualifyNewMeasurement({
    id: 'wrong-seg', at: 45, board: 17, temperature: 41, raw: [4210, 4320],
    segments: boardASegments, reference: 60.4,
  })
  assert.equal(wrong.segmentIndex, 1) // 路由仍正确选段1
  assert.equal(wrong.qualified, true)
  const wrongCoeffValue = applyV2Segment([4210, 4320], boardASegments[0].coeffs)
  assert.equal(wrongCoeffValue, 176.96)
  assert.equal(evaluateGate(wrongCoeffValue, 60.4, 2).pass, false)
  // 超范围温度不给资格
  const out = qualifyNewMeasurement({
    id: 'out', at: 45, board: 17, temperature: 70, raw: [1, 2], segments: boardASegments, reference: 1,
  })
  assert.equal(out.qualified, false)
  assert.equal(out.status, 'out-of-segment-range')
})

test('新表不可用时的接收分类：旧范围接收、独立高温段登记缺口', () => {
  const bootV1 = { selected: 'v1', layout: 1, generation: 2, activeSegments: 0, coeffs: oldCal.coeffs }
  const low = classifyIntake({ id: 'low', temperature: 22, raw: [4100, 4200], bootSelection: bootV1, oldScope: [18, 30], segments: boardASegments })
  assert.equal(low.intakeDisposition, 'accepted-old')
  assert.equal(low.indication, 363.9)
  const high = classifyIntake({ id: 'fresh', temperature: 41, raw: [4210, 4320], bootSelection: bootV1, oldScope: [18, 30], segments: boardASegments })
  assert.equal(high.intakeDisposition, 'gap')
  assert.equal(high.gap.segmentIndex, 1)
  assert.match(high.reason, /独立温漂段/)
  // 新表生效后同一请求走新分段资格
  const bootV2 = { selected: 'v2', layout: 2, generation: 3, activeSegments: 2 }
  const replayed = classifyIntake({ id: 'fresh', temperature: 41, raw: [4210, 4320], bootSelection: bootV2, oldScope: [18, 30], segments: boardASegments, reference: 60.4 })
  assert.equal(replayed.intakeDisposition, 'accepted-new')
  assert.equal(replayed.segmentIndex, 1)
})

test('同一试件跨段换表观测永远不得拼成一次完整测量', () => {
  const entries = [
    { specimen: 'SP-09', obsId: 'A', temperature: 24, layout: 1, generation: 2, segmentIndex: null, disposition: 'accepted-old' },
    { specimen: 'SP-09', obsId: 'B', temperature: 41, layout: 1, generation: 2, segmentIndex: null, disposition: 'gap', qualified: false },
    { specimen: 'SP-09', obsId: 'C', temperature: 19, layout: 2, generation: 3, segmentIndex: 0, disposition: 'qualified-new-segment', qualified: true },
  ]
  const merge = evaluateSpecimenMerge(entries)
  assert.equal(merge.mergeable, false)
  assert.equal(merge.mergedMeasurement, null)
  assert.match(merge.reason, /cross-layout-or-calibration-change/)
  assert.match(merge.reason, /cross-temperature-drift-segments/)
  assert.match(merge.reason, /contains-unprovable-gap/)
  // 单条无缺口观测本身可作为一条记录，但 evaluateSpecimenMerge 不负责生成合并值
  const single = evaluateSpecimenMerge([entries[0]])
  assert.equal(single.mergeable, true)
  assert.equal(single.mergedMeasurement, null)
})

test('旧报告不能用新布局记录重解释', () => {
  assert.throws(() => reinterpretOldReport(oldReport, { layout: 2, coeffs: [1, 2, 3, 4] }), /layout=1/)
})
