// 合成仪表的 EEPROM 系数页帧编解码与上电读回选表逻辑。
//
// 帧格式（每页 16 字节，与 data/board.json 的 page=16 对应）：
//
// 旧定长布局 v1（schema["1"] = { pages:1, q:8 }），旧采集固件只读这一固定页：
//   [0]    boardId        设备板号 u8（夹具中板 17 = 0x11）
//   [1]    layout         = 1
//   [2]    generation     校准变更代次 u8（夹具 P0 = 2）
//   [3..10] coeffs[8]     8 个定长系数字节（q=8）；旧固件实际只用前 4 个仿射参数，
//                         后 4 个是旧布局未启用的温漂保留槽
//   [11..15] legacyTail  旧固件固定页保留尾（合成夹具常量 00 0b 0c 0d 0e）
//
// 新分段温漂布局 v2（schema["2"] = { pages:2, q:12 }）：每个温漂段独占一个页帧，
// 一张新表跨两页（两段），两帧必须同 board + generation 且段号连续完整才算完整：
//   [0]      boardId        u8
//   [1]      layout         = 2
//   [2]      generation     校准变更代次 u8（夹具残页 = 3）
//   [3..6]   coeffs[4]      该段 4 个系数
//   [7]      segmentIndex   段号（0 起）
//   [8]      segmentCount   本表总段数（=2）
//   [9]      tempLow        段适用温度下限（℃，闭区间）
//   [10]     tempHigh       段适用温度上限（℃，闭区间）
//   [11]     precisionClass  精度等级（2 = 新分段等级；1 = 旧定长等级）
//   [12..13] effectiveAt    实际生效逻辑时刻 u16 LE
//   [14]     flags          保留标志（必须为 0）
//   [15]     crc8           对 [0..14] 的 CRC-8（poly 0x07, init 0x00）
//
// 关键原则：版本头 [1]==2 不代表新表完整。掉电残页可能保留了看似正确的头部，
// 但 CRC/段元数据/段集合覆盖任一不满足，启动读回都不得选择 v2。

export const PAGE_SIZE = 16

export const V1 = Object.freeze({
  layout: 1,
  headerLen: 3,
  coeffOffset: 3,
  coeffCount: 8,
  tailOffset: 11,
  tailLength: 5,
  // 与合成初始镜像 P0 尾部一致的旧固件固定填充
  legacyTail: Object.freeze([0x00, 0x0b, 0x0c, 0x0d, 0x0e]),
})

export const V2 = Object.freeze({
  layout: 2,
  coeffOffset: 3,
  coeffCount: 4,
  segmentIndexOffset: 7,
  segmentCountOffset: 8,
  tempLowOffset: 9,
  tempHighOffset: 10,
  precisionOffset: 11,
  effectiveAtOffset: 12,
  flagsOffset: 14,
  crcOffset: 15,
})

export function crc8(bytes, poly = 0x07, init = 0x00) {
  let crc = init & 0xff
  for (const byte of bytes) {
    crc ^= byte & 0xff
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ poly) & 0xff : (crc << 1) & 0xff
    }
  }
  return crc & 0xff
}

function u8(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new RangeError(`${name} 必须是 0..255 的整数，收到 ${String(value)}`)
  }
  return value
}

export function encodeV1LegacyPage({ board, generation, coeffs }) {
  u8(board, 'board')
  u8(generation, 'generation')
  if (!Array.isArray(coeffs) || coeffs.length !== V1.coeffCount) {
    throw new RangeError(`v1 需要 ${V1.coeffCount} 个系数`)
  }
  coeffs.forEach((c, i) => u8(c, `coeffs[${i}]`))
  const page = Buffer.alloc(PAGE_SIZE)
  page[0] = board
  page[1] = V1.layout
  page[2] = generation
  coeffs.forEach((c, i) => { page[V1.coeffOffset + i] = c })
  V1.legacyTail.forEach((b, i) => { page[V1.tailOffset + i] = b })
  return page
}

export function decodeV1LegacyPage(page) {
  const b = Buffer.from(page)
  if (b.length < PAGE_SIZE || b[1] !== V1.layout) return null
  const coeffs = [...b.subarray(V1.coeffOffset, V1.coeffOffset + V1.coeffCount)]
  const tail = [...b.subarray(V1.tailOffset, V1.tailOffset + V1.tailLength)]
  const coeffSane = coeffs.every(c => c <= 200)
  return {
    status: 'valid-legacy',
    kind: 'v1-legacy',
    board: b[0],
    layout: V1.layout,
    generation: b[2],
    coeffs,
    affine: coeffs.slice(0, 4),
    driftReserved: coeffs.slice(4, 8),
    tail,
    tailMatchesMarker: tail.every((v, i) => v === V1.legacyTail[i]),
    coeffSane,
  }
}

export function encodeV2SegmentFrame(frame) {
  const {
    board, generation, coeffs, segmentIndex, segmentCount,
    tempLow, tempHigh, precisionClass, effectiveAt, flags = 0,
  } = frame
  u8(board, 'board')
  u8(generation, 'generation')
  if (!Array.isArray(coeffs) || coeffs.length !== V2.coeffCount) {
    throw new RangeError(`v2 段帧需要 ${V2.coeffCount} 个系数`)
  }
  coeffs.forEach((c, i) => u8(c, `coeffs[${i}]`))
  u8(segmentIndex, 'segmentIndex')
  u8(segmentCount, 'segmentCount')
  u8(tempLow, 'tempLow')
  u8(tempHigh, 'tempHigh')
  u8(precisionClass, 'precisionClass')
  u8(flags, 'flags')
  if (!Number.isInteger(effectiveAt) || effectiveAt < 0 || effectiveAt > 0xffff) {
    throw new RangeError('effectiveAt 必须是 0..65535 的整数')
  }
  if (segmentIndex >= segmentCount) throw new RangeError('segmentIndex 必须小于 segmentCount')
  if (segmentCount < 1 || segmentCount > 4) throw new RangeError('segmentCount 必须在 1..4')
  if (tempLow >= tempHigh) throw new RangeError('tempLow 必须小于 tempHigh')
  if (![1, 2].includes(precisionClass)) throw new RangeError('precisionClass 只支持 1 或 2')

  const page = Buffer.alloc(PAGE_SIZE)
  page[0] = board
  page[1] = V2.layout
  page[2] = generation
  coeffs.forEach((c, i) => { page[V2.coeffOffset + i] = c })
  page[V2.segmentIndexOffset] = segmentIndex
  page[V2.segmentCountOffset] = segmentCount
  page[V2.tempLowOffset] = tempLow
  page[V2.tempHighOffset] = tempHigh
  page[V2.precisionOffset] = precisionClass
  page.writeUInt16LE(effectiveAt, V2.effectiveAtOffset)
  page[V2.flagsOffset] = flags
  page[V2.crcOffset] = crc8(page.subarray(0, V2.crcOffset))
  return page
}

// 只读取头部即可辨认的“疑似 v2 残页”信息（即使整帧不完整）。
export function v2HeaderLike(page) {
  const b = Buffer.from(page)
  if (b.length < V2.coeffOffset + V2.coeffCount) return null
  if (b[1] !== V2.layout) return null
  return {
    board: b[0],
    layout: V2.layout,
    generation: b[2],
    coeffs: [...b.subarray(V2.coeffOffset, V2.coeffOffset + V2.coeffCount)],
  }
}

export function decodeV2SegmentFrame(page) {
  const b = Buffer.from(page)
  if (b.length < PAGE_SIZE) return { status: 'short', reasons: ['page-too-short'] }
  if (b.every(byte => byte === 0xff)) return { status: 'blank', kind: 'blank' }

  const headerLike = v2HeaderLike(b)
  if (!headerLike) return { status: 'not-v2', kind: 'unknown' }

  const reasons = []
  const crcOk = b[V2.crcOffset] === crc8(b.subarray(0, V2.crcOffset))
  if (!crcOk) reasons.push('crc-mismatch')

  const segmentIndex = b[V2.segmentIndexOffset]
  const segmentCount = b[V2.segmentCountOffset]
  const tempLow = b[V2.tempLowOffset]
  const tempHigh = b[V2.tempHighOffset]
  const precisionClass = b[V2.precisionOffset]
  const effectiveAt = b.readUInt16LE(V2.effectiveAtOffset)
  const flags = b[V2.flagsOffset]

  if (!(segmentCount >= 1 && segmentCount <= 4)) reasons.push('bad-segment-count')
  if (segmentIndex >= segmentCount) reasons.push('segment-index-out-of-range')
  if (!(tempLow < tempHigh && tempHigh <= 99)) reasons.push('bad-temperature-range')
  if (![1, 2].includes(precisionClass)) reasons.push('bad-precision-class')
  if (flags !== 0) reasons.push('bad-flags')

  if (crcOk && reasons.length === 0) {
    return {
      status: 'valid',
      kind: 'v2-segment',
      crcOk: true,
      frame: {
        ...headerLike,
        segmentIndex,
        segmentCount,
        tempLow,
        tempHigh,
        precisionClass,
        effectiveAt,
        flags,
      },
    }
  }
  return {
    status: 'invalid',
    kind: 'v2-header-invalid',
    crcOk,
    headerLike,
    partial: true,
    reasons,
    observed: { segmentIndex, segmentCount, tempLow, tempHigh, precisionClass, flags, crc: b[V2.crcOffset] },
  }
}

// 扫描整片 flash，返回每页分类。flash 为 Buffer/Uint8Array，页大小默认 16。
export function scanFlash(flash, pageSize = PAGE_SIZE) {
  const b = Buffer.from(flash)
  const pages = []
  const pageCount = Math.floor(b.length / pageSize)
  for (let page = 0; page < pageCount; page += 1) {
    const offset = page * pageSize
    const bytes = [...b.subarray(offset, offset + pageSize)]
    const hex = Buffer.from(bytes).toString('hex')
    const isBlank = bytes.every(v => v === 0xff)
    let classification
    if (isBlank) {
      classification = { page, offset, status: 'blank', kind: 'blank', bytes, hex }
    } else {
      const legacy = decodeV1LegacyPage(bytes)
      if (legacy) {
        classification = { page, offset, status: legacy.coeffSane ? 'valid-legacy' : 'legacy-suspect', ...legacy, bytes, hex }
      } else {
        const v2 = decodeV2SegmentFrame(bytes)
        classification = { page, offset, ...v2, bytes, hex }
      }
    }
    pages.push(classification)
  }
  return pages
}

// 汇总同一 board+generation 的完整 v2 段集合。
export function collectV2Tables(pages) {
  const groups = new Map()
  for (const p of pages) {
    if (p.status !== 'valid' || p.kind !== 'v2-segment') continue
    const f = p.frame
    const key = `${f.board}|${f.generation}`
    if (!groups.has(key)) {
      groups.set(key, { board: f.board, generation: f.generation, segmentCount: f.segmentCount, frames: new Map(), pages: [] })
    }
    const g = groups.get(key)
    if (g.segmentCount !== f.segmentCount) {
      g.segmentCount = -1 // 同代次段数声明不一致
    }
    if (g.frames.has(f.segmentIndex)) g.duplicate = true
    g.frames.set(f.segmentIndex, f)
    g.pages.push(p.page)
  }
  return [...groups.values()].map(g => {
    const missing = []
    for (let i = 0; i < g.segmentCount; i += 1) {
      if (!g.frames.has(i)) missing.push(i)
    }
    return {
      board: g.board,
      generation: g.generation,
      segmentCount: g.segmentCount,
      pages: g.pages.sort((a, b) => a - b),
      segments: [...g.frames.values()].sort((a, b) => a.segmentIndex - b.segmentIndex),
      missing,
      duplicate: !!g.duplicate,
      complete: g.segmentCount > 0 && missing.length === 0 && !g.duplicate,
    }
  })
}

// 仪表启动固件的选表结果：完整 v2 代次优先（取代次最高者），否则回退可读的 v1 固定页。
// 这是“上电选择结果”的纯逻辑内核；场景引擎随后把结果写入寄存器并读回取证。
export function bootSelect(pages, { preferredLegacyPage = 0 } = {}) {
  const rejected = []
  const v2Tables = collectV2Tables(pages)
  const completeV2 = v2Tables.filter(t => t.complete)
  for (const t of v2Tables) {
    if (!t.complete) {
      rejected.push({
        choice: 'v2', board: t.board, generation: t.generation,
        reason: t.segmentCount < 0 ? 'segment-count-mismatch' : `incomplete-segments-missing-${t.missing.join(',') || '?'}`,
        pages: t.pages,
      })
    }
  }
  for (const p of pages) {
    if (p.kind === 'v2-header-invalid') {
      rejected.push({
        choice: 'v2', page: p.page, reason: `invalid-or-partial-frame:${p.reasons.join('+')}`,
        header: p.headerLike,
      })
    }
  }

  if (completeV2.length > 0) {
    completeV2.sort((a, b) => b.generation - a.generation)
    const chosen = completeV2[0]
    return {
      selected: 'v2',
      layout: 2,
      generation: chosen.generation,
      board: chosen.board,
      activeSegments: chosen.segmentCount,
      sourcePages: chosen.pages,
      segments: chosen.segments,
      rejected,
      allV2Tables: v2Tables,
    }
  }

  const legacyPages = pages.filter(p => p.kind === 'v1-legacy' && p.status === 'valid-legacy')
  const preferred = legacyPages.find(p => p.page === preferredLegacyPage) ?? legacyPages[0]
  if (preferred) {
    return {
      selected: 'v1',
      layout: 1,
      generation: preferred.generation,
      board: preferred.board,
      activeSegments: 0, // 旧定长布局没有温漂分段
      sourcePages: [preferred.page],
      coeffs: preferred.coeffs,
      rejected,
      allV2Tables: v2Tables,
    }
  }
  return { selected: 'none', layout: null, generation: null, activeSegments: 0, sourcePages: [], rejected, allV2Tables: v2Tables }
}
