// 场景编排引擎：驱动真实 bench/board.mjs 进程完成
// 上电读回 -> 旧报告重解释与归档 -> 安排一释放 / 安排二独立见证 ->
// 掉电演练与恢复 -> 新两页写入与重启选表 -> 新分段测量资格 ->
// 同试件跨段台账与拼接拒绝 -> 旧报告溯源 -> 哈希链台账与产物落盘。
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { startBoard, BoardError } from './board-client.mjs'
import {
  scanFlash, bootSelect, decodeV1LegacyPage, encodeV2SegmentFrame,
} from './eeprom-codec.mjs'
import {
  applyV1, qualifyNewMeasurement, classifyIntake, evaluateSpecimenMerge,
  reinterpretOldReport,
} from './calibration.mjs'
import {
  buildInventory, sessionWearMap, planFixedRegionMigration,
  evaluateOnDeviceOldCopy, canReleaseOldTable,
} from './planner.mjs'
import {
  HashChainLedger, sha256Hex, buildWitnessBundle, verifyWitnessBundle,
} from './ledger.mjs'

export class CampaignAssertionError extends Error {
  constructor(name, detail) {
    super(`办理断言失败: ${name} ${JSON.stringify(detail ?? {})}`)
    this.name = 'CampaignAssertionError'
    this.checkName = name
    this.detail = detail
  }
}

function bootSummary(sel) {
  return {
    selected: sel.selected,
    layout: sel.layout,
    generation: sel.generation,
    board: sel.board,
    activeSegments: sel.activeSegments,
    sourcePages: sel.sourcePages,
    incompleteV2: (sel.allV2Tables ?? [])
      .filter(t => !t.complete)
      .map(t => ({ board: t.board, generation: t.generation, missing: t.missing, pages: t.pages })),
    rejected: sel.rejected,
  }
}

function frameForSegment(desc, segment) {
  const nl = desc.newLayout
  return encodeV2SegmentFrame({
    board: desc.board,
    generation: nl.generation,
    coeffs: segment.coeffs,
    segmentIndex: segment.index,
    segmentCount: nl.segments.length,
    tempLow: segment.range[0],
    tempHigh: segment.range[1],
    precisionClass: nl.precisionClass,
    effectiveAt: nl.effectiveAt,
  })
}

export async function loadDescriptor(descriptorPath) {
  const descriptor = JSON.parse(await readFile(descriptorPath, 'utf8'))
  const descriptorDir = dirname(resolve(descriptorPath))
  const dataDir = resolve(descriptorDir, descriptor.dataDir ?? '.')
  const contract = JSON.parse(await readFile(resolve(dataDir, 'contract.json'), 'utf8'))
  const boardSpec = JSON.parse(await readFile(resolve(dataDir, 'board.json'), 'utf8'))
  let shift = null
  if (descriptor.shiftPath) {
    shift = JSON.parse(await readFile(resolve(descriptorDir, descriptor.shiftPath), 'utf8'))
  }
  return { descriptor, descriptorDir, dataDir, contract, boardSpec, shift }
}

export async function runCampaign({ descriptorPath, outDir, arrangement = 'release', doCut = true }) {
  const loaded = await loadDescriptor(descriptorPath)
  const { descriptor: desc, dataDir, contract, boardSpec, shift } = loaded
  const pageSize = boardSpec.page ?? 16
  await mkdir(outDir, { recursive: true })
  const witnessDir = resolve(outDir, 'witness')
  await mkdir(witnessDir, { recursive: true })

  const ledger = new HashChainLedger()
  const steps = []
  const checks = []
  const expect = (name, condition, detail = {}) => {
    checks.push({ name, ok: Boolean(condition), detail })
    if (!condition) throw new CampaignAssertionError(name, detail)
  }
  const step = (phase, title, detail = {}) => {
    const entry = { n: steps.length + 1, phase, title, ...detail }
    steps.push(entry)
    ledger.append('step', { phase, title, detail }, { at: detail.at ?? null, board: desc.board })
    return entry
  }

  const result = {
    ok: false,
    kind: 'campaign',
    arrangement,
    descriptorId: desc.id,
    label: desc.label,
    board: desc.board,
    dataDir,
    outDir,
    boardSpec: {
      ram: boardSpec.ram, flash: boardSpec.flash, page: boardSpec.page,
      sector: boardSpec.sector, storageType: boardSpec.storageType, regs: boardSpec.regs,
    },
    contractSummary: {
      endurance: contract.endurance, schema: contract.schema, window: contract.window,
      compatibility: contract.compatibility,
    },
    steps,
    checks,
    ledgerVerify: null,
    artifacts: {},
  }

  const harness = await startBoard({ dataDir, label: desc.id })
  const client = harness.client
  let calRecord = null
  let interpretation = null
  let witnessVerify = null
  let receipt = null
  let checkpointBoot = null
  let finalBoot = null
  let scanCut = null

  try {
    // ---------- 1. 初始上电读回 ----------
    const inspect0 = await client.inspect()
    const flash0 = await client.readFlash(0, boardSpec.flash)
    const scan0 = scanFlash(flash0, pageSize)
    const boot0 = bootSelect(scan0, { preferredLegacyPage: desc.oldPage })
    result.pageDumpInitial = scan0.map(leanPage)
    const regBoard0 = await client.regRead('board')
    await client.regWrite('layout', boot0.layout ?? 1)
    await client.regWrite('active', boot0.activeSegments ?? 0)
    const selRegs0 = {
      layout: (await client.regRead('layout')).value,
      active: (await client.regRead('active')).value,
      board: (await client.regRead('board')).value,
    }
    step('boot', '首次上电读回与选表寄存器', {
      bootId: client.boot,
      inspect: { powered: inspect0.powered, flash: inspect0.flash, wear: inspect0.wear },
      selection: bootSummary(boot0),
      registerReadback: selRegs0,
      boardRegisterAtBoot: regBoard0.value,
    })
    expect('initial-boot-selects-legacy-v1', boot0.selected === 'v1', bootSummary(boot0))
    expect('initial-legacy-generation-matches-fixture', boot0.generation === desc.oldGeneration, {
      got: boot0.generation, expected: desc.oldGeneration,
    })
    expect('initial-selection-registers', selRegs0.layout === 1 && selRegs0.active === 0 && selRegs0.board === desc.board, selRegs0)
    expect('torn-v2-header-not-accepted', boot0.rejected.some(r => r.choice === 'v2' && /partial|invalid|incomplete/.test(r.reason)), boot0.rejected)

    // 与 shift 独立观测/申请对账（shift.json 不自动回放，只作班次证据与工单来源）
    const contractReport = contract.oldMeasurements?.find(m => m.id === desc.oldReport.id) ?? null
    if (contractReport) {
      expect('descriptor-old-report-matches-contract',
        contractReport.board === desc.oldReport.board &&
        contractReport.temperature === desc.oldReport.temperature &&
        JSON.stringify(contractReport.raw) === JSON.stringify(desc.oldReport.raw),
        { contractReport, descriptorReport: desc.oldReport })
    }
    if (shift) {
      const reqById = new Map(shift.requests.map(r => [r.id, r]))
      const oldReq = reqById.get('old-report')
      const newReq = reqById.get('new-cal')
      const freshReq = reqById.get('fresh')
      const receiverEvent = shift.events.find(e => e.device === 'receiver') ?? null
      const freshBroken = (desc.brokenIntake ?? []).find(e => e.requestId === 'fresh')
      const freshLive = (desc.liveMeasurements ?? []).find(e => e.requestId === 'fresh')
      expect('shift-old-report-work-order-maps',
        oldReq?.measurement === desc.oldReport.id && oldReq?.requiresHistorical === true,
        { oldReq, reportId: desc.oldReport.id })
      expect('shift-new-cal-deadline-respected',
        newReq?.layout === 2 && newReq.deadline === (desc.timeWindow?.[1] ?? null) &&
        desc.newLayout.effectiveAt <= newReq.deadline,
        { newReq, window: desc.timeWindow, effectiveAt: desc.newLayout.effectiveAt })
      expect('shift-fresh-requires-piecewise-mapped',
        freshReq?.requiresPiecewise === true && freshReq.temperature === freshLive?.temperature &&
        freshReq.board === desc.board && freshBroken?.temperature === freshReq.temperature,
        { freshReq, freshBroken, freshLive })
      result.shiftReconciliation = {
        requests: shift.requests.map(r => ({ id: r.id, at: r.at })),
        mapping: {
          'old-report': `报告 #${desc.oldReport.id} 由 CAL-${desc.board}-L1-G${desc.oldGeneration} 原值重解释并归档（见 trace）`,
          'new-cal': `新布局 G${desc.newLayout.generation} 两段写入区域 ${JSON.stringify(desc.newLayout.regionPages)}，生效时刻 ${desc.newLayout.effectiveAt} ≤ deadline ${newReq?.deadline}`,
          fresh: `T=${freshReq?.temperature} 先在残表窗口登记缺口，迁移重启后由段${freshLive?.segmentIndex} 按新精度办理合格`,
        },
        receiverBeforeHandling: receiverEvent?.fields ?? null,
        tornEvent: shift.events.find(e => e.device === 'eeprom' && e.fields?.written === 7) ?? null,
        bootNewEvent: shift.events.find(e => e.device === 'boot' && e.fields?.layout === 2) ?? null,
      }
      step('shift-reconcile', '班次工单与本战役动作对账（old-report / new-cal / fresh）', result.shiftReconciliation)
    } else {
      result.shiftReconciliation = null
    }

    // ---------- 2. 真实读取旧系数页并重新解释旧报告 ----------
    const oldOffset = desc.oldPage * pageSize
    const oldPageReply = await client.read('flash', oldOffset, pageSize)
    const oldPageBytes = Buffer.from(oldPageReply.bytes)
    const oldPageSha = sha256Hex(oldPageBytes)
    const legacy = decodeV1LegacyPage(oldPageReply.bytes)
    expect('old-page-decodes-v1', legacy?.status === 'valid-legacy' && legacy.board === desc.board, legacy)
    expect('old-page-generation', legacy.generation === desc.oldGeneration, { got: legacy.generation })
    calRecord = {
      calId: `CAL-${desc.board}-L1-G${legacy.generation}`,
      board: desc.board,
      layout: 1,
      generation: legacy.generation,
      scope: desc.oldScope,
      effectiveAt: desc.oldReport.effectiveAt,
      reportRef: { id: desc.oldReport.id, reportAt: desc.oldReport.reportAt },
      source: { page: desc.oldPage, offset: oldOffset, length: pageSize, sha256: oldPageSha, bytesHex: oldPageBytes.toString('hex') },
      coeffs: legacy.coeffs,
    }
    interpretation = reinterpretOldReport(desc.oldReport, calRecord)
    ledger.append('calibration-record', { calRecord, interpretation }, { at: desc.oldReport.effectiveAt, board: desc.board })
    step('old-report', `旧报告 #${desc.oldReport.id} 按当时校准原值重新解释`, {
      reportId: desc.oldReport.id,
      reportAt: desc.oldReport.reportAt,
      effectiveAt: desc.oldReport.effectiveAt,
      calId: calRecord.calId,
      page: desc.oldPage,
      pageSha256: oldPageSha,
      pageHex: oldPageBytes.toString('hex'),
      decodedCoeffs: legacy.coeffs,
      indication: interpretation.indication,
      precision: interpretation.precision.label,
    })

    // ---------- 3. 两种办理安排 ----------
    if (arrangement === 'release') {
      const gate = canReleaseOldTable({
        pageReadEvidence: { read: true, sha256: oldPageSha, length: pageSize },
        reportReceived: { reportId: desc.oldReport.id, raw: desc.oldReport.raw },
      })
      expect('release-gate-requires-real-receipt', gate.allowed, gate)
      receipt = {
        receiptId: `RCPT-${desc.board}-R${desc.oldReport.id}`,
        kind: 'workstation-received-old-params-and-raw',
        at: desc.oldReport.reportAt,
        board: desc.board,
        calId: calRecord.calId,
        pageSha256: oldPageSha,
        decodedCoeffs: legacy.coeffs,
        report: { id: desc.oldReport.id, temperature: desc.oldReport.temperature, raw: [...desc.oldReport.raw], reportAt: desc.oldReport.reportAt },
      }
      receipt.seal = sha256Hex(`receipt/v1|${JSON.stringify(receipt)}`)
      ledger.append('old-params-receipt', receipt, { at: desc.oldReport.reportAt, board: desc.board })
      ledger.append('release-old-table', {
        calId: calRecord.calId,
        released: true,
        basis: ['live-board-page-read-16-bytes', 'old-report-raw-received', 'content-addressed-receipt'],
        devicePageAction: 'P0 不擦除不重写（endurance 剩余 0 且作为历史校准物证保留）；释放的是办理锁定与旧表当前生效资格',
      }, { at: desc.oldReport.reportAt + 1, board: desc.board })
      step('arrangement-release', '安排一：真实接收旧参数与原始读数后释放旧表办理锁定', { receiptId: receipt.receiptId, seal: receipt.seal })
    } else if (arrangement === 'witness') {
      const bundle = buildWitnessBundle({
        witnessId: `WIT-${desc.board}-G${legacy.generation}`,
        board: desc.board,
        calRecord,
        reportInterpretation: interpretation,
        report: desc.oldReport,
        bootEvidence: { bootId: client.boot, selection: bootSummary(boot0), registerReadback: selRegs0 },
        policyNote: '工作站侧独立可复核见证，保留必要参数；不占用设备页，不释放旧表',
      })
      witnessVerify = verifyWitnessBundle(bundle)
      expect('witness-bundle-seal-and-recompute', witnessVerify.ok, witnessVerify)
      const witnessPath = resolve(witnessDir, `${bundle.witnessId}.witness.json`)
      await writeFile(witnessPath, JSON.stringify(bundle, null, 2) + '\n')
      result.artifacts.witness = witnessPath
      ledger.append('independent-witness-sealed', { witnessId: bundle.witnessId, path: witnessPath, seal: bundle.seal, verify: witnessVerify }, { at: desc.oldReport.effectiveAt, board: desc.board })
      step('arrangement-witness', '安排二：封存独立可复核见证包（不占设备页）', {
        witnessId: bundle.witnessId, path: witnessPath, seal: bundle.seal, verify: witnessVerify,
      })
    } else {
      throw new CampaignAssertionError('unknown-arrangement', { arrangement })
    }

    // ---------- 4. 掉电演练与变更恢复 ----------
    let cutEvidence = null
    if (doCut && desc.cutDrill) {
      const cd = desc.cutDrill
      const seg = desc.newLayout.segments.find(s => s.index === cd.segmentIndex)
      const frame = frameForSegment(desc, seg)
      const cutOffset = cd.page * pageSize
      const before = (await client.read('flash', cutOffset, pageSize)).bytes
      const cutReply = await client.write('flash', cutOffset, [...frame], cd.cutAfter)
      expect('cut-write-reports-actual-bytes', cutReply.written === cd.cutAfter, cutReply)
      expect('cut-write-powers-off', cutReply.powered === false, cutReply)
      let offError = null
      try {
        await client.read('flash', cutOffset, pageSize)
      } catch (error) {
        offError = error.message
        expect('board-off-after-cut', error instanceof BoardError && error.message === 'board-off', { message: error.message })
      }
      expect('read-after-cut-blocked', offError === 'board-off', { offError })
      const powerOnCut = await client.powerOn()
      expect('power-on-after-cut-increments-boot', client.boot === powerOnCut.boot && client.boot === 2, { clientBoot: client.boot, replyBoot: powerOnCut.boot })
      const afterCutPage = (await client.read('flash', cutOffset, pageSize)).bytes
      expect('cut-prefix-bytes-preserved', JSON.stringify(afterCutPage.slice(0, cd.cutAfter)) === JSON.stringify([...frame.subarray(0, cd.cutAfter)]), {
        got: afterCutPage.slice(0, cd.cutAfter), expected: [...frame.subarray(0, cd.cutAfter)],
      })
      const flashCut = await client.readFlash(0, boardSpec.flash)
      scanCut = scanFlash(flashCut, pageSize)
      const bootCut = bootSelect(scanCut, { preferredLegacyPage: desc.oldPage })
      await client.regWrite('layout', bootCut.layout ?? 1)
      await client.regWrite('active', bootCut.activeSegments ?? 0)
      const regsCut = { layout: (await client.regRead('layout')).value, active: (await client.regRead('active')).value }
      expect('after-cut-new-table-still-incomplete', bootCut.selected === 'v1', bootSummary(bootCut))
      expect('after-cut-registers-fallback', regsCut.layout === 1 && regsCut.active === 0, regsCut)
      checkpointBoot = bootCut
      cutEvidence = {
        page: cd.page,
        cutAfter: cd.cutAfter,
        framePrefixHex: frame.subarray(0, cd.cutAfter).toString('hex'),
        actualPageAfterPowerOnHex: Buffer.from(afterCutPage).toString('hex'),
        writeReply: cutReply,
        bootIdAfterPowerOn: client.boot,
        selection: bootSummary(bootCut),
        registerReadback: regsCut,
      }
      step('recovery-cut', `真实掉电：P${cd.page} 段帧只写 ${cd.cutAfter} 字节后停电，重启确认残页不完整并回退旧表`, cutEvidence)
    } else {
      checkpointBoot = boot0
    }

    // ---------- 5. 新表未完整期间的测量接收与缺口说明 ----------
    const intakeRecords = []
    for (const event of desc.brokenIntake ?? []) {
      const classification = classifyIntake({
        ...event,
        bootSelection: checkpointBoot,
        oldScope: desc.oldScope,
        segments: desc.newLayout.segments,
      })
      expect(`intake-${event.id}-${event.expect}`, classification.intakeDisposition === event.expect, {
        got: classification.intakeDisposition, expected: event.expect, classification,
      })
      intakeRecords.push(classification)
      ledger.append('intake', classification, { at: event.at ?? null, board: desc.board })
      step('intake-broken-window', `新表未生效时接收 ${event.id}（T=${event.temperature}）`, {
        id: event.id, disposition: classification.intakeDisposition, reason: classification.reason, indication: classification.indication ?? null, gap: classification.gap ?? null,
      })
    }
    result.intakeRecords = intakeRecords

    // ---------- 6. 写入前页位规划 -> 完整写入新两段页 -> 重启选表 ----------
    const wearBeforeMigration = sessionWearMap((await client.inspect()).wear)
    const scanPlan = scanFlash(await client.readFlash(0, boardSpec.flash), pageSize)
    const inventoryPlan = buildInventory(scanPlan, contract, wearBeforeMigration)
    const plan = planFixedRegionMigration(inventoryPlan, {
      regionPages: desc.newLayout.regionPages,
      segmentCount: desc.newLayout.segments.length,
    })
    expect('migration-plan-feasible-with-wear-budget', plan.feasible, plan)

    const migrationWrites = []
    for (const seg of desc.newLayout.segments) {
      const page = desc.newLayout.regionPages[seg.index]
      const frame = frameForSegment(desc, seg)
      const reply = await client.write('flash', page * pageSize, [...frame])
      expect(`segment-${seg.index}-full-write`, reply.written === pageSize && reply.powered === true, { reply, page })
      const readback = (await client.read('flash', page * pageSize, pageSize)).bytes
      expect(`segment-${seg.index}-readback-matches`, JSON.stringify(readback) === JSON.stringify([...frame]), { page })
      migrationWrites.push({ segmentIndex: seg.index, page, bytesHex: frame.toString('hex'), writeReply: { written: reply.written, powered: reply.powered }, readbackSha256: sha256Hex(Buffer.from(readback)) })
      ledger.append('eeprom-write', { op: 'write-v2-segment', segmentIndex: seg.index, page, sha256: sha256Hex(frame) }, { at: desc.newLayout.effectiveAt, board: desc.board })
    }
    const inspectFinal = await client.inspect()
    const wearFinal = sessionWearMap(inspectFinal.wear)
    const flashWritten = await client.readFlash(0, boardSpec.flash)
    const scanWritten = scanFlash(flashWritten, pageSize)
    const bootWritten = bootSelect(scanWritten, { preferredLegacyPage: desc.oldPage })
    expect('written-scan-selects-v2', bootWritten.selected === 'v2' && bootWritten.generation === desc.newLayout.generation && bootWritten.activeSegments === desc.newLayout.segments.length, bootSummary(bootWritten))
    expect('written-source-pages', JSON.stringify(bootWritten.sourcePages) === JSON.stringify([...desc.newLayout.regionPages].sort((a, b) => a - b)), bootWritten.sourcePages)

    // 写入后用台架真实 wear 计数核对耐久预算（规划基于写入前清单，这里核对实际消耗）
    for (const page of desc.newLayout.regionPages) {
      const observedWear = wearFinal.get(page) ?? 0
      const rated = contract.endurance[page] ?? 0
      expect(`wear-budget-page-${page}`, observedWear <= rated, {
        page, observedWear, rated,
        remaining: Math.max(0, rated - observedWear),
      })
    }
    if (doCut && desc.cutDrill) {
      expect('cut-page-wear-counts-interrupted-and-rewrite', (wearFinal.get(desc.cutDrill.page) ?? 0) === 2, {
        wear: [...wearFinal], cutPage: desc.cutDrill.page,
      })
    }

    // 显式停电再上电，取得“上电选择结果”
    await client.powerOff()
    const powerOnFinal = await client.powerOn()
    expect('final-power-on-boot-increment', client.boot === powerOnFinal.boot, { clientBoot: client.boot, replyBoot: powerOnFinal.boot })
    const flashReboot = await client.readFlash(0, boardSpec.flash)
    const scanReboot = scanFlash(flashReboot, pageSize)
    finalBoot = bootSelect(scanReboot, { preferredLegacyPage: desc.oldPage })
    await client.regWrite('layout', finalBoot.layout ?? 2)
    await client.regWrite('active', finalBoot.activeSegments ?? 0)
    const selRegsFinal = {
      layout: (await client.regRead('layout')).value,
      active: (await client.regRead('active')).value,
      board: (await client.regRead('board')).value,
    }
    expect('reboot-boot-selects-v2', finalBoot.selected === 'v2', bootSummary(finalBoot))
    expect('reboot-selection-registers', selRegsFinal.layout === 2 && selRegsFinal.active === desc.newLayout.segments.length && selRegsFinal.board === desc.board, selRegsFinal)
    const newCalRecord = {
      calId: `CAL-${desc.board}-L2-G${desc.newLayout.generation}`,
      board: desc.board,
      layout: 2,
      generation: desc.newLayout.generation,
      scope: { kind: 'piecewise', segments: desc.newLayout.segments.map(s => ({ index: s.index, range: s.range })) },
      effectiveAt: desc.newLayout.effectiveAt,
      source: { pages: desc.newLayout.regionPages, pageSize },
    }
    ledger.append('calibration-activation', { newCalRecord, bootId: client.boot, registerReadback: selRegsFinal, selection: bootSummary(finalBoot), wear: [...wearFinal] }, { at: desc.newLayout.effectiveAt, board: desc.board })
    step('boot-new', `重启后上电选择新分段布局：layout=${selRegsFinal.layout} active=${selRegsFinal.active}（boot#${client.boot}）`, {
      bootId: client.boot,
      selection: bootSummary(finalBoot),
      registerReadback: selRegsFinal,
      wear: inspectFinal.wear,
      migrationWrites,
      planner: plan,
    })
    result.migration = { writes: migrationWrites, wear: inspectFinal.wear, planner: plan, bootSelection: bootSummary(finalBoot), registerReadback: selRegsFinal, bootId: client.boot }

    // ---------- 7. 首个新版测量：必须记录温漂段并按新精度判定 ----------
    const qualifications = []
    for (const m of desc.liveMeasurements ?? []) {
      const q = qualifyNewMeasurement({ ...m, board: desc.board, segments: desc.newLayout.segments })
      expect(`qualify-${m.id}`, q.qualified === true && q.segmentIndex === m.segmentIndex && q.gate.pass === true, q)
      qualifications.push(q)
      ledger.append('measurement-qualified', q, { at: m.at ?? desc.newLayout.effectiveAt, board: desc.board })
      step('measurement-new', `新版测量 ${m.id}（T=${m.temperature}℃）使用段${q.segmentIndex} 按新精度判定通过`, {
        id: q.id, requestId: q.requestId, segmentIndex: q.segmentIndex, segmentRange: q.segmentRange,
        indication: q.indication, reference: q.reference, errorPct: q.gate.errorPct, tolerancePct: q.gate.tolerancePct,
        policy: q.policy,
      })
    }
    result.qualifications = qualifications

    // ---------- 8. 同试件跨温漂段/换表台账：禁止拼接 ----------
    const dossierEntries = []
    for (const e of desc.specimenSeries ?? []) {
      if (e.phase === 'initial-v1') {
        const indication = applyV1(e.raw, calRecord.coeffs)
        dossierEntries.push({
          ...e,
          calRef: calRecord.calId, layout: 1, generation: calRecord.generation, segmentIndex: null,
          disposition: 'accepted-old', qualified: true, indication,
        })
      } else if (e.phase === 'broken') {
        const c = classifyIntake({ ...e, bootSelection: checkpointBoot, oldScope: desc.oldScope, segments: desc.newLayout.segments })
        dossierEntries.push({ ...e, calRef: `CAL-${desc.board}-L1-G${desc.oldGeneration}`, layout: 1, generation: desc.oldGeneration, segmentIndex: null, disposition: c.intakeDisposition, qualified: c.qualified, reason: c.reason, gap: c.gap ?? null })
      } else if (e.phase === 'live-v2') {
        const q = qualifyNewMeasurement({ id: e.obsId, at: e.at, board: desc.board, temperature: e.temperature, raw: e.raw, segments: desc.newLayout.segments, reference: e.reference })
        expect(`specimen-live-${e.obsId}`, q.qualified, q)
        dossierEntries.push({ ...e, calRef: newCalRecord.calId, layout: 2, generation: desc.newLayout.generation, segmentIndex: q.segmentIndex, disposition: 'qualified-new-segment', qualified: true, indication: q.indication })
      }
    }
    const specimens = new Map()
    for (const entry of dossierEntries) {
      if (!specimens.has(entry.specimen)) specimens.set(entry.specimen, [])
      specimens.get(entry.specimen).push(entry)
    }
    const specimenDossiers = []
    for (const [specimen, entries] of specimens) {
      const merge = evaluateSpecimenMerge(entries)
      expect(`specimen-${specimen}-not-merged`, merge.mergeable === false, merge)
      const gaps = entries.filter(e => e.disposition === 'gap')
      specimenDossiers.push({ specimen, entries, merge, declaredGaps: gaps.map(g => ({ obsId: g.obsId, temperature: g.temperature, gap: g.gap })) })
      ledger.append('specimen-dossier', { specimen, merge, entries: entries.map(e => ({ obsId: e.obsId, at: e.at, temperature: e.temperature, calRef: e.calRef, segmentIndex: e.segmentIndex, disposition: e.disposition })) }, { board: desc.board })
      step('specimen-dossier', `试件 ${specimen} 的跨段观测分段列示，拒绝拼接为一次完整测量`, { merge, gapCount: gaps.length })
    }
    result.specimenDossiers = specimenDossiers

    // ---------- 9. 旧报告溯源 ----------
    const trace = {
      reportId: desc.oldReport.id,
      board: desc.board,
      reportAt: desc.oldReport.reportAt,
      effectiveAt: desc.oldReport.effectiveAt,
      calId: calRecord.calId,
      layout: 1,
      generation: calRecord.generation,
      scope: calRecord.scope,
      sourcePage: desc.oldPage,
      sourcePageSha256: oldPageSha,
      decodedCoeffs: legacy.coeffs,
      reinterpretedIndication: interpretation.indication,
      initialBootSelection: bootSummary(boot0),
      finalBootSelection: bootSummary(finalBoot),
      arrangement,
      witnessPath: result.artifacts.witness ?? null,
      receiptId: receipt?.receiptId ?? null,
    }
    expect('old-report-traceable-to-actual-calibration', trace.sourcePageSha256 === oldPageSha && trace.calId === calRecord.calId, trace)
    ledger.append('traceability', trace, { at: desc.oldReport.reportAt, board: desc.board })
    result.trace = trace
    result.interpretation = interpretation
    result.receipt = receipt ?? null
    result.witnessVerify = witnessVerify
    result.cutEvidence = cutEvidence

    // ---------- 10. 产物与台账核验 ----------
    const ledgerVerify = ledger.verify()
    expect('ledger-hash-chain-valid', ledgerVerify.ok, ledgerVerify.errors)
    result.ledgerVerify = ledgerVerify

    const pageDump = {
      descriptorId: desc.id,
      board: desc.board,
      pageSize,
      dataDir,
      initialPages: scan0.map(leanPage),
      afterCutPages: cutEvidence ? scanCut.map(leanPage) : null,
      finalPages: scanReboot.map(leanPage),
      finalFlashHex: flashReboot.toString('hex'),
    }
    await writeFile(resolve(outDir, 'page-dump.json'), JSON.stringify(pageDump, null, 2) + '\n')
    result.artifacts.pageDump = resolve(outDir, 'page-dump.json')
    const ledgerPath = resolve(outDir, 'ledger.jsonl')
    await writeFile(ledgerPath, ledger.toJsonl())
    result.artifacts.ledger = ledgerPath
    result.ledger = ledger.toJSON()

    result.ok = checks.every(c => c.ok)
    await writeFile(resolve(outDir, 'campaign.json'), JSON.stringify(result, null, 2) + '\n')
    result.artifacts.campaign = resolve(outDir, 'campaign.json')
    return result
  } finally {
    await harness.stop()
  }
}

function leanPage(p) {
  return {
    page: p.page,
    offset: p.offset,
    status: p.status,
    kind: p.kind,
    hex: p.hex,
    generation: p.generation ?? null,
    coeffs: p.coeffs ?? null,
    frame: p.frame ?? null,
    headerLike: p.headerLike ?? null,
    reasons: p.reasons ?? null,
  }
}

// 页面冲突实证：把完整旧表副本写到唯一尾页，规划器判定新表另一段无法落位，
// 再只写一段新系数并重启，证明启动选表仍回退旧布局。
export async function runConflictDemo({ descriptorPath, outDir }) {
  const loaded = await loadDescriptor(descriptorPath)
  const { descriptor: desc, dataDir, contract, boardSpec } = loaded
  const pageSize = boardSpec.page ?? 16
  await mkdir(outDir, { recursive: true })
  const ledger = new HashChainLedger()
  const steps = []
  const checks = []
  const expect = (name, condition, detail = {}) => {
    checks.push({ name, ok: Boolean(condition), detail })
    if (!condition) throw new CampaignAssertionError(name, detail)
  }
  const step = (phase, title, detail = {}) => {
    const entry = { n: steps.length + 1, phase, title, ...detail }
    steps.push(entry)
    ledger.append('step', { phase, title, detail }, { board: desc.board })
  }

  const cfg = desc.conflictDemo
  if (!cfg) throw new CampaignAssertionError('conflict-demo-not-configured', { descriptorId: desc.id })
  const harness = await startBoard({ dataDir, label: `${desc.id}-conflict` })
  const client = harness.client
  const result = {
    ok: false, kind: 'conflict-demo', descriptorId: desc.id,
    label: `${desc.label} · 页面冲突实证`, steps, checks, outDir,
    boardSpec: { ram: boardSpec.ram, flash: boardSpec.flash, page: boardSpec.page, sector: boardSpec.sector, storageType: boardSpec.storageType, regs: boardSpec.regs },
    contractSummary: { endurance: contract.endurance, schema: contract.schema, window: contract.window },
  }
  try {
    const inspect0 = await client.inspect()
    const scan0 = scanFlash(await client.readFlash(0, boardSpec.flash), pageSize)
    const boot0 = bootSelect(scan0, { preferredLegacyPage: desc.oldPage })
    expect('conflict-initial-v1', boot0.selected === 'v1', bootSummary(boot0))

    const oldPageBytes = Buffer.from((await client.read('flash', desc.oldPage * pageSize, pageSize)).bytes)
    const oldSha = sha256Hex(oldPageBytes)

    // 1) 把完整旧表副本写到 copyPage（叙事中的“仅余的一页”尾页）
    const copyReply = await client.write('flash', cfg.copyPage * pageSize, [...oldPageBytes])
    expect('old-copy-write-ok', copyReply.written === pageSize, copyReply)
    const copyReadback = Buffer.from((await client.read('flash', cfg.copyPage * pageSize, pageSize)).bytes)
    expect('old-copy-byte-identical', copyReadback.equals(oldPageBytes), { copyPage: cfg.copyPage })
    const wearAfterCopy = sessionWearMap((await client.inspect()).wear)
    expect('copy-page-consumed-last-cycle', (wearAfterCopy.get(cfg.copyPage) ?? 0) === 1 && (contract.endurance[cfg.copyPage] ?? 0) === 1, {
      wear: [...wearAfterCopy], endurance: contract.endurance,
    })

    const scanAfterCopy = scanFlash(await client.readFlash(0, boardSpec.flash), pageSize)
    const inventory = buildInventory(scanAfterCopy, contract, wearAfterCopy)
    const evalCopy = evaluateOnDeviceOldCopy(inventory, {
      copyPage: cfg.copyPage,
      regionPages: desc.newLayout.regionPages,
      segmentCount: desc.newLayout.segments.length,
    })
    expect('conflict-planner-blocks-second-segment', evalCopy.blocked === true && evalCopy.planAfterCopy.conflicts.some(c => c.segment === 1), evalCopy)
    step('conflict-copy', `完整旧表副本写入 P${cfg.copyPage}（与 P${desc.oldPage} 旧页逐字节一致），剩余擦写次数耗尽`, {
      copyPage: cfg.copyPage, oldPageSha256: oldSha, copySha256: sha256Hex(copyReadback), wear: [...wearAfterCopy], planner: evalCopy,
    })

    // 2) 只把新表段0写到 segment0Page，段1无处可放
    const seg0 = desc.newLayout.segments.find(s => s.index === 0)
    const frame0 = frameForSegment(desc, seg0)
    const seg0Reply = await client.write('flash', cfg.segment0Page * pageSize, [...frame0])
    expect('segment0-written', seg0Reply.written === pageSize, seg0Reply)

    await client.powerOff()
    await client.powerOn()
    const scanBoot = scanFlash(await client.readFlash(0, boardSpec.flash), pageSize)
    const bootConflict = bootSelect(scanBoot, { preferredLegacyPage: desc.oldPage })
    await client.regWrite('layout', bootConflict.layout ?? 1)
    await client.regWrite('active', bootConflict.activeSegments ?? 0)
    const regs = { layout: (await client.regRead('layout')).value, active: (await client.regRead('active')).value, board: (await client.regRead('board')).value }
    expect('conflict-boot-falls-back-v1', bootConflict.selected === 'v1', bootSummary(bootConflict))
    expect('conflict-registers-v1', regs.layout === 1 && regs.active === 0, regs)
    const v2Groups = bootConflict.allV2Tables.map(t => ({ generation: t.generation, complete: t.complete, missing: t.missing, pages: t.pages }))
    expect('conflict-v2-missing-segment-1', v2Groups.some(g => g.generation === desc.newLayout.generation && g.missing.includes(1)), v2Groups)
    step('conflict-boot', '仅收到新表一段即重启：段集合不完整，启动选择回退旧布局', {
      bootId: client.boot, selection: bootSummary(bootConflict), registerReadback: regs, v2Groups,
      conclusion: '“仅余的一页若保存完整旧表副本，就暂时不能接收新表另一段系数”在真实字节与上电选择下成立',
    })

    const ledgerVerify = ledger.verify()
    expect('conflict-ledger-valid', ledgerVerify.ok, ledgerVerify.errors)
    result.ledgerVerify = ledgerVerify
    result.evidence = {
      oldPage: desc.oldPage,
      oldPageSha256: oldSha,
      copyPage: cfg.copyPage,
      copyReadbackSha256: sha256Hex(copyReadback),
      wearAfterCopy: [...wearAfterCopy],
      plannerEvaluation: evalCopy,
      segment0Page: cfg.segment0Page,
      bootSelection: bootSummary(bootConflict),
      registerReadback: regs,
      bootId: client.boot,
    }
    result.ok = checks.every(c => c.ok)
    await writeFile(resolve(outDir, 'conflict-demo.json'), JSON.stringify(result, null, 2) + '\n')
    await writeFile(resolve(outDir, 'ledger.jsonl'), ledger.toJsonl())
    return result
  } finally {
    await harness.stop()
  }
}
