import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  crc8, encodeV1LegacyPage, decodeV1LegacyPage,
  encodeV2SegmentFrame, decodeV2SegmentFrame, scanFlash, bootSelect, collectV2Tables,
} from '../lib/eeprom-codec.mjs'

const root = new URL('..', import.meta.url).pathname
const seeded = await readFile(`${root}/data/initial.bin`)
const seededFlash = seeded.subarray(64)

test('CRC-8 确定性且帧往返一致', () => {
  assert.equal(crc8(Buffer.from([1, 2, 3])), crc8(Buffer.from([1, 2, 3])))
  const frame = encodeV2SegmentFrame({
    board: 17, generation: 3, coeffs: [20, 18, 14, 10],
    segmentIndex: 0, segmentCount: 2, tempLow: 18, tempHigh: 34,
    precisionClass: 2, effectiveAt: 49,
  })
  assert.equal(frame.length, 16)
  assert.equal(frame[15], crc8(frame.subarray(0, 15)))
  const decoded = decodeV2SegmentFrame(frame)
  assert.equal(decoded.status, 'valid')
  assert.deepEqual(decoded.frame.coeffs, [20, 18, 14, 10])
  assert.equal(decoded.frame.segmentIndex, 0)
})

test('v1 旧页编码器可逐字节复现夹具 P0（旧定长布局真实字节）', () => {
  const p0 = seededFlash.subarray(0, 16)
  const decoded = decodeV1LegacyPage(p0)
  assert.equal(decoded.status, 'valid-legacy')
  assert.equal(decoded.board, 17)
  assert.equal(decoded.generation, 2)
  assert.deepEqual(decoded.coeffs, [40, 39, 34, 21, 5, 7, 8, 0])
  const reencoded = encodeV1LegacyPage({ board: decoded.board, generation: decoded.generation, coeffs: decoded.coeffs })
  assert.ok(reencoded.equals(p0), '重编码必须与夹具原始 P0 逐字节一致')
})

test('夹具初始镜像：P0 旧表有效，P1 是头似 v2 的掉电残页，P2/P3 空白', () => {
  const pages = scanFlash(seededFlash)
  assert.equal(pages.length, 4)
  assert.equal(pages[0].status, 'valid-legacy')
  assert.equal(pages[1].status, 'invalid')
  assert.equal(pages[1].kind, 'v2-header-invalid')
  assert.deepEqual(pages[1].headerLike, { board: 17, layout: 2, generation: 3, coeffs: [20, 18, 14, 10] })
  assert.ok(pages[1].reasons.includes('crc-mismatch'))
  assert.equal(pages[2].status, 'blank')
  assert.equal(pages[3].status, 'blank')
  const boot = bootSelect(pages)
  assert.equal(boot.selected, 'v1')
  assert.equal(boot.layout, 1)
  assert.equal(boot.generation, 2)
  assert.equal(boot.activeSegments, 0)
  assert.deepEqual(boot.sourcePages, [0])
})

test('版本头正确但缺段/CRC 错时不得选择 v2', () => {
  // 只写段0（P2），段1 缺失
  const flash = Buffer.from(seededFlash)
  const seg0 = encodeV2SegmentFrame({
    board: 17, generation: 3, coeffs: [20, 18, 14, 10],
    segmentIndex: 0, segmentCount: 2, tempLow: 18, tempHigh: 34, precisionClass: 2, effectiveAt: 49,
  })
  seg0.copy(flash, 32)
  const tables = collectV2Tables(scanFlash(flash))
  const gen3 = tables.find(t => t.generation === 3)
  assert.equal(gen3.complete, false)
  assert.deepEqual(gen3.missing, [1])
  const boot = bootSelect(scanFlash(flash))
  assert.equal(boot.selected, 'v1')

  // 完整两帧但篡改一个系数字节（CRC 失配）
  const seg1 = encodeV2SegmentFrame({
    board: 17, generation: 3, coeffs: [6, 7, 4, 9],
    segmentIndex: 1, segmentCount: 2, tempLow: 35, tempHigh: 53, precisionClass: 2, effectiveAt: 49,
  })
  seg1.copy(flash, 48)
  flash[32 + 3] ^= 0xff // 破坏 P2 段0 的 c0 且不重算 CRC
  const bootTampered = bootSelect(scanFlash(flash))
  assert.equal(bootTampered.selected, 'v1')
  assert.ok(bootTampered.rejected.some(r => r.page === 2 && /crc-mismatch/.test(r.reason)))
})

test('两页完整同代次段帧 -> 启动选择 v2 且 activeSegments=2', () => {
  const flash = Buffer.alloc(64, 0xff)
  const frames = [
    encodeV2SegmentFrame({ board: 17, generation: 3, coeffs: [20, 18, 14, 10], segmentIndex: 0, segmentCount: 2, tempLow: 18, tempHigh: 34, precisionClass: 2, effectiveAt: 49 }),
    encodeV2SegmentFrame({ board: 17, generation: 3, coeffs: [6, 7, 4, 9], segmentIndex: 1, segmentCount: 2, tempLow: 35, tempHigh: 53, precisionClass: 2, effectiveAt: 49 }),
  ]
  frames[0].copy(flash, 16) // P1
  frames[1].copy(flash, 32) // P2
  const boot = bootSelect(scanFlash(flash))
  assert.equal(boot.selected, 'v2')
  assert.equal(boot.layout, 2)
  assert.equal(boot.generation, 3)
  assert.equal(boot.activeSegments, 2)
  assert.deepEqual(boot.sourcePages, [1, 2])
  assert.equal(boot.segments[1].coeffs[0], 6)
})

test('编码器拒绝越界与不一致参数', () => {
  assert.throws(() => encodeV2SegmentFrame({
    board: 256, generation: 1, coeffs: [1, 2, 3, 4], segmentIndex: 0, segmentCount: 2,
    tempLow: 1, tempHigh: 2, precisionClass: 2, effectiveAt: 1,
  }), /board/)
  assert.throws(() => encodeV2SegmentFrame({
    board: 1, generation: 1, coeffs: [1, 2, 3, 4], segmentIndex: 1, segmentCount: 2,
    tempLow: 5, tempHigh: 2, precisionClass: 2, effectiveAt: 1,
  }), /tempLow/)
  assert.throws(() => encodeV1LegacyPage({ board: 1, generation: 1, coeffs: [1, 2] }), /8 个系数/)
})
