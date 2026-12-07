// 合成电能参比表的校准换算、温漂分段与测量资格规则。
// 全部公式与精度等级均为本地合成约定，不对应真实计量标准。

export const PRECISION_CLASSES = Object.freeze({
  1: Object.freeze({
    key: 'legacy-fixed',
    label: '旧定长布局精度（无温漂分段，宽限）',
    tolerancePct: 0.8,
    piecewise: false,
  }),
  2: Object.freeze({
    key: 'segmented-drift',
    label: '新分段温漂精度（逐段修正，严限）',
    tolerancePct: 0.2,
    piecewise: true,
  }),
})

// 旧 v1 定长页：8 字节中前 4 个是仿射参数 [增益A, 增益B, 偏置A, 偏置B]，
// 旧采集固件的固定换算只使用这 4 个；后 4 个温漂保留槽不参与旧表读数。
export function applyV1(raw, coeffs8) {
  const [g0, g1, o0, o1] = coeffs8
  const [r0, r1] = raw
  const numerator = r0 * g0 + r1 * g1 + o0 * 1000 + o1 * 100
  return numerator / 1000
}

// 新 v2 段帧：每段 4 个系数，同一仿射核但编码按段独立。
export function applyV2Segment(raw, coeffs4) {
  const [g0, g1, o0, o1] = coeffs4
  const [r0, r1] = raw
  const numerator = r0 * g0 + r1 * g1 + o0 * 1000 + o1 * 100
  return numerator / 1000
}

// 区间为闭区间；场景里各段整数边界互不重叠（如 [18,34]、[35,53]）。
export function selectSegment(segments, temperature) {
  if (!Number.isFinite(temperature)) return null
  return segments.find(s => temperature >= s.range[0] && temperature <= s.range[1]) ?? null
}

export function withinRange(range, temperature) {
  return temperature >= range[0] && temperature <= range[1]
}

export function evaluateGate(indication, reference, precisionClass) {
  const cls = PRECISION_CLASSES[precisionClass]
  if (!cls) throw new RangeError(`未知精度等级 ${precisionClass}`)
  if (!Number.isFinite(reference) || reference === 0) {
    // 合成场景的标准值均为非零；零参考单独按绝对误差处理
    const absError = Math.abs(indication - reference)
    return {
      pass: absError <= cls.tolerancePct / 100,
      absError,
      errorPct: null,
      tolerancePct: cls.tolerancePct,
      precisionClass,
    }
  }
  const errorPct = (Math.abs(indication - reference) / Math.abs(reference)) * 100
  return {
    pass: errorPct <= cls.tolerancePct + 1e-12,
    errorPct,
    tolerancePct: cls.tolerancePct,
    precisionClass,
  }
}

// 用“报告当时实际生效的校准记录”重新解释旧试测报告。
export function reinterpretOldReport(report, calRecord) {
  if (!calRecord || calRecord.layout !== 1) {
    throw new Error('旧报告只能用 layout=1 的当时校准记录重新解释')
  }
  const indication = applyV1(report.raw, calRecord.coeffs)
  return {
    reportId: report.id,
    board: report.board,
    temperature: report.temperature,
    raw: [...report.raw],
    reportAt: report.reportAt,
    calibration: {
      calId: calRecord.calId,
      board: calRecord.board,
      layout: calRecord.layout,
      generation: calRecord.generation,
      scope: calRecord.scope,
      effectiveAt: calRecord.effectiveAt,
      sourcePage: calRecord.source?.page ?? null,
      sourcePageSha256: calRecord.source?.sha256 ?? null,
    },
    formula: 'E = (raw0*c0 + raw1*c1 + c2*1000 + c3*100) / 1000',
    coeffsUsed: calRecord.coeffs.slice(0, 4),
    driftReservedIgnored: calRecord.coeffs.slice(4, 8),
    indication,
    precision: PRECISION_CLASSES[1],
    note: '按旧定长固件的实际换算原值重算；旧布局不做温漂分段修正。',
  }
}

// 对一条新布局测量做完整资格办理：必须选中温漂段、使用新等级闸门，
// 禁止用旧布局的宽限精度给新版测量判通过。
export function qualifyNewMeasurement({ id, at, board, temperature, raw, segments, reference, requestId = null }) {
  const segment = selectSegment(segments, temperature)
  if (!segment) {
    return {
      id, requestId, at, board, temperature, raw: [...raw],
      status: 'out-of-segment-range',
      qualified: false,
      reason: `温度 ${temperature}℃ 不在新表任一段适用范围 ${JSON.stringify(segments.map(s => s.range))} 内`,
      segment: null,
    }
  }
  const indication = applyV2Segment(raw, segment.coeffs)
  const gate = evaluateGate(indication, reference, 2)
  return {
    id, requestId, at, board, temperature, raw: [...raw],
    status: gate.pass ? 'qualified-new-segment' : 'failed-new-gate',
    qualified: gate.pass,
    layout: 2,
    segmentIndex: segment.index,
    segmentLabel: segment.label ?? `段${segment.index}`,
    segmentRange: segment.range,
    coeffsUsed: [...segment.coeffs],
    indication,
    reference,
    gate,
    precision: PRECISION_CLASSES[2],
    policy: 'requiresPiecewise=true：必须记录温漂段并按新分段精度判定',
  }
}

// 新表不可读/不完整时的接收分类：
//  - 当前上电选择为旧 v1，且温度落在旧表可证实范围 -> accepted-old（按旧校准接收）
//  - 否则该独立温段无校准可证实 -> gap（只接收原始读数，明确缺口，不得伪造通过）
export function classifyIntake({ temperature, raw, bootSelection, oldScope, segments, reference = null, id, at = null }) {
  if (bootSelection?.selected === 'v2' && bootSelection.activeSegments > 0) {
    const qualified = qualifyNewMeasurement({
      id, at, temperature, raw, segments,
      reference: reference ?? applyV2Segment(raw, selectSegment(segments, temperature)?.coeffs ?? [0, 0, 0, 0]),
    })
    return { ...qualified, intakeDisposition: qualified.qualified ? 'accepted-new' : 'rejected-new' }
  }
  if (bootSelection?.selected === 'v1' && withinRange(oldScope, temperature)) {
    const indication = applyV1(raw, bootSelection.coeffs ?? [])
    return {
      id, at, temperature, raw: [...raw],
      intakeDisposition: 'accepted-old',
      status: 'accepted-under-old-layout',
      qualified: true,
      layout: 1,
      generation: bootSelection.generation,
      scope: oldScope,
      indication,
      precision: PRECISION_CLASSES[1],
      reason: `新表未完整生效；温度 ${temperature}℃ 在旧仪表可证实范围 ${JSON.stringify(oldScope)} 内，按旧校准接收`,
    }
  }
  const inNewSegment = selectSegment(segments, temperature)
  return {
    id, at, temperature, raw: [...raw],
    intakeDisposition: 'gap',
    status: 'unprovable-segment-gap',
    qualified: false,
    segmentHint: inNewSegment ? inNewSegment.index : null,
    reason: inNewSegment
      ? `新分段表未完整/上电未选择 v2，且温度 ${temperature}℃ 属于独立温漂段 ${inNewSegment.index} ${JSON.stringify(inNewSegment.range)}，旧表范围 ${JSON.stringify(oldScope)} 不能证实该段`
      : `温度 ${temperature}℃ 既不在旧表范围 ${JSON.stringify(oldScope)}，也不在新表分段范围内`,
    gap: {
      kind: 'independent-temperature-segment',
      temperature,
      segmentIndex: inNewSegment ? inNewSegment.index : null,
      requiredLayout: 2,
      resolution: '新表两页系数完整写入并重启选择 v2 后，对同一请求重新办理测量资格',
    },
  }
}

// 同一试件的多条观测能否拼成“一次完整有效测量”。
// 规则：温度/段/校准代次/布局任一不同，就只是分段观测集，禁止合并为单次测量。
export function evaluateSpecimenMerge(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { mergeable: false, reason: 'no-entries', mergedMeasurement: null }
  }
  const keys = new Set(entries.map(e => [
    e.specimen, e.board, e.layout ?? null, e.generation ?? null,
    e.segmentIndex ?? 'none', e.temperature,
  ].join('|')))
  const distinctCalibrations = new Set(entries.map(e => `${e.layout ?? '?'}|${e.generation ?? '?'}|${e.segmentIndex ?? '-'}`))
  const temperatures = new Set(entries.map(e => e.temperature))
  const hasGap = entries.some(e => e.disposition === 'gap' || e.qualified === false)
  const mergeable = entries.length === 1 && !hasGap
  const reasons = []
  if (entries.length > 1) reasons.push('multi-observation-series')
  if (distinctCalibrations.size > 1) reasons.push('cross-layout-or-calibration-change')
  if (temperatures.size > 1) reasons.push('cross-temperature-drift-segments')
  if (hasGap) reasons.push('contains-unprovable-gap')
  return {
    mergeable,
    mergedMeasurement: null, // 永远不产出拼接后的“一次完整测量”
    reason: mergeable ? 'single-observation' : reasons.join('+'),
    distinctCalibrations: [...distinctCalibrations],
    temperatures: [...temperatures],
    rule: '同一试件跨温漂段且换表/换校准的观测只能分段列示，不得拼接为一次完整有效测量',
  }
}
