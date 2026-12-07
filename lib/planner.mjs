// EEPROM 页位规划：把“实际读回的页状态”与 contract.endurance 剩余擦写次数结合，
// 决定新表两段系数落到哪些页，并显式给出冲突（例如唯一尾页被完整旧表副本占用）。

export function sessionWearMap(inspectWear) {
  // 台架 inspect 返回 [[page, count], ...]
  return new Map(Array.isArray(inspectWear) ? inspectWear : [])
}

export function remainingCycles(contract, page, wear = new Map()) {
  const rated = Number.isInteger(contract?.endurance?.[page]) ? contract.endurance[page] : 0
  const used = wear.get(page) ?? 0
  return Math.max(0, rated - used)
}

// 把扫描分类与耐久合并成页清单。
export function buildInventory(pages, contract, wear = new Map()) {
  return pages.map(p => ({
    page: p.page,
    status: p.status,
    kind: p.kind,
    hex: p.hex,
    remainingCycles: remainingCycles(contract, p.page, wear),
    frame: p.frame ?? null,
    headerLike: p.headerLike ?? null,
    reasons: p.reasons ?? [],
  })).sort((a, b) => a.page - b.page)
}

const OCCUPYING_STATUSES = new Set(['valid-legacy', 'valid', 'legacy-suspect'])

// 固定固件区域分配：新布局两张段页按 segment 顺序占用 regionPages。
// 返回每个段的分配动作与无法落位的冲突。
export function planFixedRegionMigration(inventory, { regionPages, segmentCount, extraOpsByPage = {} } = {}) {
  const allocations = []
  const conflicts = []
  for (let segment = 0; segment < segmentCount; segment += 1) {
    const page = regionPages[segment]
    if (page === undefined) {
      conflicts.push({ segment, reason: 'region-too-short', regionPages })
      continue
    }
    const inv = inventory.find(p => p.page === page)
    if (!inv) {
      conflicts.push({ segment, page, reason: 'page-out-of-flash' })
      continue
    }
    const opsNeeded = 1 + (extraOpsByPage[page] ?? 0) // 每次完整段帧写算 1 次页编程；掉电重写额外计
    if (inv.remainingCycles < opsNeeded) {
      conflicts.push({
        segment, page, reason: 'endurance-budget-exhausted',
        remainingCycles: inv.remainingCycles, opsNeeded,
      })
      continue
    }
    if (OCCUPYING_STATUSES.has(inv.status)) {
      conflicts.push({
        segment, page, reason: `page-occupied-by-${inv.kind ?? inv.status}`,
        remainingCycles: inv.remainingCycles,
        occupant: inv.frame ? { board: inv.frame.board, layout: inv.frame.layout ?? 2, generation: inv.frame.generation } : { kind: inv.kind },
      })
      continue
    }
    const action = inv.status === 'invalid' || inv.kind === 'v2-header-invalid'
      ? 'overwrite-torn-prefix-in-place'
      : 'program-blank-page'
    allocations.push({ segment, page, action, programOps: opsNeeded, remainingBefore: inv.remainingCycles })
  }
  return {
    feasible: conflicts.length === 0 && allocations.length === segmentCount,
    allocations,
    conflicts,
    statement: conflicts.length === 0
      ? `新表 ${segmentCount} 段可落入区域 ${JSON.stringify(regionPages)}`
      : `新表仅能落实 ${allocations.length}/${segmentCount} 段；冲突：${conflicts.map(c => `段${c.segment}@P${c.page ?? '?'}:${c.reason}`).join('；')}`,
  }
}

// 无固定区域时的通用贪心分配（预留：测试与其它板型使用）。
export function planFreePlacement(inventory, { segmentCount, forbidPages = [], preferTornSameGeneration = null } = {}) {
  const candidates = inventory
    .filter(p => !forbidPages.includes(p.page))
    .filter(p => p.remainingCycles >= 1)
    .filter(p => !OCCUPYING_STATUSES.has(p.status))
    .map(p => ({
      page: p.page,
      score: (p.kind === 'v2-header-invalid' && preferTornSameGeneration != null && p.headerLike?.generation === preferTornSameGeneration) ? 0 : 1,
      remaining: p.remainingCycles,
    }))
    .sort((a, b) => a.score - b.score || b.remaining - a.remaining || a.page - b.page)
  const allocations = []
  const conflicts = []
  for (let segment = 0; segment < segmentCount; segment += 1) {
    const pick = candidates[segment]
    if (!pick) {
      conflicts.push({ segment, reason: 'no-allocatable-page' })
    } else {
      allocations.push({ segment, page: pick.page, action: 'program', programOps: 1 })
    }
  }
  return { feasible: conflicts.length === 0, allocations, conflicts }
}

// “把完整旧表副本写到唯一尾页”这一安排的冲突预检（依据真实清单）。
export function evaluateOnDeviceOldCopy(inventory, { copyPage, regionPages, segmentCount }) {
  const copyTarget = inventory.find(p => p.page === copyPage)
  const afterCopy = inventory.map(p => p.page === copyPage
    ? { ...p, status: 'valid-legacy-copy', kind: 'v1-legacy-copy', remainingCycles: Math.max(0, p.remainingCycles - 1) }
    : p)
  const plan = planFixedRegionMigration(afterCopy, { regionPages, segmentCount })
  return {
    copyPage,
    copyTarget: copyTarget ? { page: copyTarget.page, status: copyTarget.status, remainingBefore: copyTarget.remainingCycles } : null,
    inventoryAfterCopy: afterCopy.map(p => ({ page: p.page, status: p.status, remainingCycles: p.remainingCycles })),
    planAfterCopy: plan,
    blocked: !plan.feasible,
    statement: plan.feasible
      ? '旧表副本占用该页后新表仍可落位'
      : `完整旧表副本保存到 P${copyPage} 后，新表另一段系数无可用页：${plan.statement}`,
  }
}

// 工作站释放旧表的前置闸门：必须真实收到旧报告参数与原始读数。
export function canReleaseOldTable({ pageReadEvidence, reportReceived }) {
  const missing = []
  if (!pageReadEvidence?.read || !pageReadEvidence.sha256 || pageReadEvidence.length !== 16) {
    missing.push('board-page-read-with-bytes-and-sha256')
  }
  if (!reportReceived?.raw || !Array.isArray(reportReceived.raw) || reportReceived.raw.length === 0) {
    missing.push('old-report-raw-readings')
  }
  if (!reportReceived?.reportId) missing.push('old-report-id')
  return { allowed: missing.length === 0, missing }
}
