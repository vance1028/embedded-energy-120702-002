// 生成第二套合成板 fixtures/board-b/initial.bin：
// 64B RAM(全 0) + 64B flash：
//   P0  板42 旧 v1 代次1 完整定长系数页
//   P1  板42 新 v2 代次2 段0 的 7 字节掉电残前缀（随后 9 字节为 FF）
//   P2/P3 全 FF
// 用法：node scripts/make-fixture-b.mjs
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { encodeV1LegacyPage, encodeV2SegmentFrame, PAGE_SIZE } from '../lib/eeprom-codec.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(root, 'fixtures/board-b/initial.bin')

const ram = Buffer.alloc(64, 0x00)
const flash = Buffer.alloc(64, 0xff)

const oldPage = encodeV1LegacyPage({ board: 42, generation: 1, coeffs: [31, 28, 20, 15, 4, 6, 9, 2] })
oldPage.copy(flash, 0)

const seg0 = encodeV2SegmentFrame({
  board: 42,
  generation: 2,
  coeffs: [30, 22, 16, 12],
  segmentIndex: 0,
  segmentCount: 2,
  tempLow: 10,
  tempHigh: 29,
  precisionClass: 2,
  effectiveAt: 55,
})
// 模拟只真实写入前 7 字节后停电
seg0.subarray(0, 7).copy(flash, PAGE_SIZE)

await writeFile(out, Buffer.concat([ram, flash]))
console.log('wrote', out, 'bytes=', 64 + 64)
console.log('P0', [...flash.subarray(0, 16)].map(b => b.toString(16).padStart(2, '0')).join(' '))
console.log('P1', [...flash.subarray(16, 32)].map(b => b.toString(16).padStart(2, '0')).join(' '))
