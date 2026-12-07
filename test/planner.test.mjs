import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  remainingCycles, buildInventory, planFixedRegionMigration, planFreePlacement,
  evaluateOnDeviceOldCopy, canReleaseOldTable, sessionWearMap,
} from '../lib/planner.mjs'
import { scanFlash } from '../lib/eeprom-codec.mjs'
import { readFile } from 'node:fs/promises'

const root = new URL('..', import.meta.url).pathname
const contract = JSON.parse(await readFile(`${root}/data/contract.json`, 'utf8'))
const seededFlash = (await readFile(`${root}/data/initial.bin`)).subarray(64)

function inventoryFromSeeded(wearEntries = []) {
  const pages = scanFlash(seededFlash)
  return buildInventory(pages, contract, sessionWearMap(wearEntries))
}

test('剩余次数 = contract.endurance - 本进程真实 wear', () => {
  assert.equal(remainingCycles(contract, 0), 0)
  assert.equal(remainingCycles(contract, 3), 1)
  assert.equal(remainingCycles(contract, 2, new Map([[2, 3]])), 11)
  assert.equal(remainingCycles(contract, 3, new Map([[3, 1]])), 0)
  assert.equal(remainingCycles(contract, 3, new Map([[3, 5]])), 0) // 不出现负数
})

test('初始清单 + 固定区域 [2,3]：规划可行，P2 为残页覆盖、P3 空白', () => {
  const inv = inventoryFromSeeded()
  const plan = planFixedRegionMigration(inv, { regionPages: [2, 3], segmentCount: 2 })
  assert.equal(plan.feasible, true, plan.statement)
  assert.deepEqual(plan.allocations.map(a => [a.segment, a.page, a.action]), [
    [0, 2, 'program-blank-page'],
    [1, 3, 'program-blank-page'],
  ])
})

test('P2 发生 7 字节掉电后（wear P2=1，页变为 invalid 残页）：恢复写仍可落位', () => {
  // 构造与引擎一致的掉电后 P2：前 7 字节为段0 前缀，其余 FF
  const flash = Buffer.from(seededFlash)
  const prefix = [17, 2, 3, 20, 18, 14, 10]
  prefix.forEach((b, i) => { flash[32 + i] = b })
  const pages = scanFlash(flash)
  const inv = buildInventory(pages, contract, new Map([[2, 1]]))
  const p2 = inv.find(p => p.page === 2)
  assert.equal(p2.status, 'invalid')
  assert.equal(p2.remainingCycles, 13)
  const plan = planFixedRegionMigration(inv, { regionPages: [2, 3], segmentCount: 2 })
  assert.equal(plan.feasible, true, plan.statement)
  assert.equal(plan.allocations[0].action, 'overwrite-torn-prefix-in-place')
  // 掉电写 + 完整重写共 2 次编程，P2 预算 14 足够
  assert.ok(p2.remainingCycles >= 1)
})

test('冲突实证：完整旧表副本占用 P3（其剩余仅 1 次且已用）后段1 无页可落', () => {
  const inv = inventoryFromSeeded([[3, 1]]) // 副本写入已消耗 P3 最后一次
  // 模拟副本写入后扫描：P3 现在是有效 v1 旧表副本（与 P0 同字节）
  const flash = Buffer.from(seededFlash)
  seededFlash.subarray(0, 16).copy(flash, 48)
  const invCopy = buildInventory(scanFlash(flash), contract, new Map([[3, 1]]))
  const evalCopy = evaluateOnDeviceOldCopy(invCopy, { copyPage: 3, regionPages: [2, 3], segmentCount: 2 })
  assert.equal(evalCopy.blocked, true)
  assert.equal(evalCopy.planAfterCopy.feasible, false)
  assert.ok(evalCopy.planAfterCopy.conflicts.some(c => c.segment === 1 && c.page === 3))
  assert.match(evalCopy.statement, /另一段系数无可用页/)
})

test('板42 页面区域 [1,2] 且 P1 预算恰为 2：掉电+重写后恰好耗尽', async () => {
  const bContract = JSON.parse(await readFile(`${root}/fixtures/board-b/contract.json`, 'utf8'))
  const bFlash = (await readFile(`${root}/fixtures/board-b/initial.bin`)).subarray(64)
  // 掉电演练在 P1：cut 写 1 次
  let inv = buildInventory(scanFlash(bFlash), bContract, new Map([[1, 1]]))
  const plan = planFixedRegionMigration(inv, { regionPages: [1, 2], segmentCount: 2 })
  assert.equal(plan.feasible, true, plan.statement)
  assert.equal(plan.allocations[0].page, 1)
  // 完整重写再 1 次后 wear P1=2 = endurance[1]
  inv = buildInventory(scanFlash(bFlash), bContract, new Map([[1, 2], [2, 1]]))
  const p1 = inv.find(p => p.page === 1)
  assert.equal(p1.remainingCycles, 0)
  const post = planFixedRegionMigration(inv, { regionPages: [1, 2], segmentCount: 2 })
  assert.equal(post.feasible, false)
  assert.ok(post.conflicts.some(c => c.segment === 0 && c.reason === 'endurance-budget-exhausted'))
})

test('释放旧表闸门：必须同时有真实页读证据与报告原始读数', () => {
  assert.equal(canReleaseOldTable({}).allowed, false)
  assert.equal(canReleaseOldTable({
    pageReadEvidence: { read: true, sha256: 'abc', length: 16 },
    reportReceived: { reportId: 17, raw: [1, 2] },
  }).allowed, true)
  const missing = canReleaseOldTable({
    pageReadEvidence: { read: true, length: 16 },
    reportReceived: { reportId: 17 },
  })
  assert.equal(missing.allowed, false)
  assert.deepEqual(missing.missing.sort(), ['board-page-read-with-bytes-and-sha256', 'old-report-raw-readings'])
})

test('无固定区域贪心分配避开被占用页与预算耗尽页', () => {
  const inv = inventoryFromSeeded()
  const free = planFreePlacement(inv, { segmentCount: 2, forbidPages: [0, 1] })
  assert.equal(free.feasible, true)
  assert.deepEqual(free.allocations.map(a => a.page).sort(), [2, 3])
})
