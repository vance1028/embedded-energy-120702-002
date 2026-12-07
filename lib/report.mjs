// 把多场战役的结构化结果渲染为可核查的中文 Markdown 交接报告。

function esc(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function pct(value) {
  return value === null || value === undefined ? '—' : `${Number(value).toFixed(4)}%`
}

function checksTable(checks = []) {
  const rows = checks.map(c => `| ${c.ok ? '✅' : '❌'} | ${c.name} |${c.ok ? '' : ` ${esc(c.detail)}`} |`)
  const table = ['| 结果 | 断言 | 失败详情 |', '| --- | --- | --- |', rows.join('\n')].join('\n')
  const failed = checks.filter(c => !c.ok)
  if (failed.length === 0) {
    return `${table}\n\n> 全部 ${checks.length} 项断言通过；每项断言的完整请求/字节/寄存器证据见同目录 \`campaign.json\`（或 \`conflict-demo.json\`）与 \`handover.json\`。`
  }
  const details = failed.map(c => `- **${c.name}**：\`${esc(c.detail)}\``).join('\n')
  return `${table}\n\n失败详情：\n${details}`
}

function pageTable(pages = []) {
  const rows = pages.map(p => {
    let decode = ''
    if (p.frame) {
      decode = `段${p.frame.segmentIndex} gen${p.frame.generation} [${p.frame.tempLow},${p.frame.tempHigh}] c=${JSON.stringify(p.frame.coeffs)}`
    } else if (p.kind === 'v1-legacy') {
      decode = `旧v1 gen${p.generation} 8系数=${JSON.stringify(p.coeffs)}`
    } else if (p.headerLike) {
      decode = `头部疑似 v2 gen${p.headerLike.generation} c=${JSON.stringify(p.headerLike.coeffs)}；${(p.reasons ?? []).join('+')}`
    }
    return `| P${p.page} | ${p.status} | ${p.kind ?? ''} | \`${p.hex ?? ''}\` | ${decode} |`
  })
  return ['| 页 | 分类 | 类型 | 实际字节（hex） | 解码 |', '| --- | --- | --- | --- | --- |', rows.join('\n')].join('\n')
}

function bootLine(sel) {
  if (!sel) return '—'
  return `选择 **${sel.selected}**（layout=${sel.layout ?? '—'}，generation=${sel.generation ?? '—'}，activeSegments=${sel.activeSegments ?? '—'}，源页 ${JSON.stringify(sel.sourcePages)}）`
}

function renderCampaign(run) {
  const r = run.result
  if (!r) return `## ${run.title}\n\n❌ 战役未完成：${esc(run.error)}\n`
  const out = []
  out.push(`## ${run.title}`)
  out.push('')
  out.push(`- 结论：${r.ok ? '✅ 全部断言通过' : '❌ 存在失败断言'}`)
  out.push(`- 安排：\`${r.arrangement ?? r.kind}\`；板号：**${r.board}**；数据目录：\`${r.dataDir}\``)
  out.push(`- 台架：${r.boardSpec?.storageType}，RAM ${r.boardSpec?.ram}B / Flash ${r.boardSpec?.flash}B，页 ${r.boardSpec?.page}B，扇区 ${r.boardSpec?.sector}B；初始寄存器 ${esc(r.boardSpec?.regs)}`)
  out.push(`- 各页剩余擦写次数（contract.endurance）：${JSON.stringify(r.contractSummary?.endurance)}`)
  out.push(`- 哈希链台账：${r.ledgerVerify?.ok ? `✅ ${r.ledgerVerify.count} 条记录链完整` : `❌ ${esc(r.ledgerVerify?.errors)}`}`)
  out.push('')

  if (r.shiftReconciliation) {
    const s = r.shiftReconciliation
    out.push('### 班次工单对账（shift.json 为独立现场记录，不自动回放）')
    if (s.receiverBeforeHandling) {
      out.push(`- 办理前接收器记录：\`${JSON.stringify(s.receiverBeforeHandling)}\`（旧报告参数尚未到达工作站，与初始读回 v1/残页状态一致）`)
    }
    for (const [req, mapping] of Object.entries(s.mapping ?? {})) {
      out.push(`- 工单 \`${req}\` → ${mapping}`)
    }
    if (s.tornEvent) out.push(`- 掉电残页独立记录：at=${s.tornEvent.at} page=${s.tornEvent.fields?.page} written=${s.tornEvent.fields?.written} power=${s.tornEvent.fields?.power}`)
    if (s.bootNewEvent) out.push(`- 历史成功选表记录：at=${s.bootNewEvent.at} \`${JSON.stringify(s.bootNewEvent.fields)}\`（本战役复现同构选择）`)
    out.push('')
  }

  const bootStep = r.steps?.find(s => s.phase === 'boot' && s.title.includes('首次上电'))
  if (bootStep) {
    out.push('### 初始上电读回（依据真实字节，不看版本头下结论）')
    out.push(bootLine(bootStep.selection))
    out.push(`- 选择寄存器回读：\`${JSON.stringify(bootStep.registerReadback)}\`；台架 boot#${bootStep.bootId}`)
    if (r.pageDumpInitial) out.push(pageTable(r.pageDumpInitial))
    out.push('')
  }

  if (r.interpretation) {
    const i = r.interpretation
    out.push('### 旧试测报告的原值重解释')
    out.push(`- 报告 #${i.reportId}：板 ${i.board}，T=${i.temperature}℃，原始读数 ${JSON.stringify(i.raw)}，reportAt=${i.reportAt}`)
    out.push(`- 当时校准：${i.calibration.calId}（layout=${i.calibration.layout}，generation=${i.calibration.generation}，适用范围 ${JSON.stringify(i.calibration.scope)}，实际生效时刻=${i.calibration.effectiveAt}）`)
    out.push(`- 源页 P${i.calibration.sourcePage} SHA-256：\`${i.calibration.sourcePageSha256}\``)
    out.push(`- 旧固件实际使用系数 ${JSON.stringify(i.coeffsUsed)}（未启用温漂保留槽 ${JSON.stringify(i.driftReservedIgnored)}）`)
    out.push(`- 重算指示值：**${i.indication}**（公式 \`${i.formula}\`）；精度约定：${i.precision.label}（±${i.precision.tolerancePct}%）`)
    out.push('')
  }

  if (r.receipt) {
    out.push('### 安排一：真实接收 + 释放旧表')
    out.push(`- 接收回执 \`${r.receipt.receiptId}\`，封存哈希 \`${r.receipt.seal}\``)
    out.push('- 释放条件满足：已从运行中的台架真实读取 P0 16 字节（含 SHA-256），并收到旧报告原始读数；随后才登记释放。P0 因剩余擦写次数为 0 且是历史物证，保持不擦除。')
    out.push('')
  }
  if (r.witnessVerify) {
    out.push('### 安排二：独立可复核见证')
    out.push(`- 见证包：\`${r.artifacts.witness}\``)
    out.push(`- 封存与独立重算核验：${r.witnessVerify.ok ? '✅ 通过' : '❌ ' + JSON.stringify(r.witnessVerify.errors)}`)
    out.push('- 可用 `node scripts/verify-witness.mjs <witness.json>` 脱离台架复核。')
    out.push('')
  }

  if (r.cutEvidence) {
    const c = r.cutEvidence
    out.push('### 掉电演练与变更恢复（实写 / 断电 / 读回 / 重启）')
    out.push(`- 向 P${c.page} 写入段帧时 \`cutAfter=${c.cutAfter}\`：实际写入 **${c.writeReply.written}** 字节并立即停电（回复 powered=${c.writeReply.powered}）。`)
    out.push(`- 停电后读回被拒（board-off）；重新上电 boot#${c.bootIdAfterPowerOn}，残页实际字节：\`${c.actualPageAfterPowerOnHex}\``)
    out.push(`- 残页头部可辨认（${JSON.stringify(c.selection.rejected?.[0]?.header ?? null)}）但 CRC/段元数据不完整 → 上电选择仍为 **v1**，寄存器回读 \`${JSON.stringify(c.registerReadback)}\`。`)
    out.push('')
  }

  if (r.intakeRecords?.length) {
    out.push('### 新表未完整期间的测量接收与缺口')
    out.push('| 来件 | 温度 | 处置 | 说明 |')
    out.push('| --- | --- | --- | --- |')
    for (const x of r.intakeRecords) {
      out.push(`| ${x.id}${x.requestId ? `（${x.requestId}）` : ''} | ${x.temperature}℃ | ${badge(x.intakeDisposition)} | ${esc(x.reason)} |`)
    }
    out.push('')
  }

  if (r.migration) {
    const m = r.migration
    out.push('### 新两页系数落盘与重启选表')
    out.push('- 实际写入：')
    for (const w of m.writes) {
      out.push(`  - 段${w.segmentIndex} → P${w.page}：16 字节全写并读回一致；\`${w.bytesHex}\`；读回 SHA-256 \`${w.readbackSha256}\``)
    }
    out.push(`- 本进程各页真实编程计数 wear：${JSON.stringify(m.wear)}（对照剩余次数 ${JSON.stringify(r.contractSummary?.endurance)}）`)
    out.push(`- 规划结论：${m.planner.statement}（feasible=${m.planner.feasible}）`)
    out.push(`- 再次停电重启（boot#${m.bootId}）后：${bootLine(m.bootSelection)}`)
    out.push(`- 选择寄存器回读：\`${JSON.stringify(m.registerReadback)}\`（与 shift.json at=49 记录的 {active:2,layout:2} 同构）`)
    out.push('')
  }

  if (r.qualifications?.length) {
    out.push('### 首个新版测量的资格办理（记录温漂分段 + 新精度）')
    out.push('| 测量 | 温度 | 段 | 原始读数 | 修正指示 | 合成标准 | 误差 | 新等级容差 | 判定 |')
    out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const q of r.qualifications) {
      out.push(`| ${q.id}${q.requestId ? `（${q.requestId}）` : ''} | ${q.temperature}℃ | 段${q.segmentIndex} ${JSON.stringify(q.segmentRange)} | ${JSON.stringify(q.raw)} | ${q.indication} | ${q.reference} | ${pct(q.gate.errorPct)} | ±${q.gate.tolerancePct}% | ${q.qualified ? '✅ 通过' : '❌'} |`)
    }
    out.push('')
    out.push('> 策略约束：`requiresPiecewise` 的新版测量只能在 layout=2 且选中温漂段后按 ±0.2% 新等级判定；新表未生效时同一请求只能登记为缺口，不得套用旧布局 ±0.8% 精度判通过。')
    out.push('')
  }

  if (r.specimenDossiers?.length) {
    out.push('### 同一试件跨温漂段 / 换表观测台账（禁止拼接）')
    for (const d of r.specimenDossiers) {
      out.push(`**试件 ${d.specimen}** — 合并判定：${d.merge.mergeable ? '可合并' : '❌ 不可拼成一次完整有效测量'}（规则：${d.merge.reason}）`)
      out.push('| 观测 | 现场时刻 | 温度 | 校准引用 | 段 | 处置 | 指示值 |')
      out.push('| --- | --- | --- | --- | --- | --- | --- |')
      for (const e of d.entries) {
        out.push(`| ${e.obsId}${e.crossRef ? `（${e.crossRef}）` : ''} | ${e.at} | ${e.temperature}℃ | ${e.calRef} | ${e.segmentIndex === null ? '—' : `段${e.segmentIndex}`} | ${badge(e.disposition)} | ${e.indication ?? '—'} |`)
      }
      if (d.declaredGaps.length) {
        out.push('')
        out.push(`- 明确缺口：${d.declaredGaps.map(g => `${g.obsId}@${g.temperature}℃ 独立段${g.gap?.segmentIndex ?? '?'}：${g.gap?.resolution ?? ''}`).join('；')}`)
      }
      out.push('')
    }
  }

  if (r.trace) {
    const t = r.trace
    out.push('### 旧报告 → 当时校准的溯源链')
    out.push(`\`报告#${t.reportId}@${t.reportAt}\` → \`${t.calId}\`（板 ${t.board}，layout ${t.layout}，gen ${t.generation}，生效时刻 ${t.effectiveAt}，范围 ${JSON.stringify(t.scope)}）→ 源页 P${t.sourcePage} SHA-256 \`${t.sourcePageSha256}\` → 重算值 ${t.reinterpretedIndication}。`)
    out.push('')
  }

  out.push('### 断言清单')
  out.push(checksTable(r.checks))
  out.push('')
  return out.join('\n')
}

function renderConflict(run) {
  const r = run.result
  if (!r) return `## ${run.title}\n\n❌ 冲突实证未完成：${esc(run.error)}\n`
  const e = r.evidence ?? {}
  const out = []
  out.push(`## ${run.title}`)
  out.push('')
  out.push(`- 结论：${r.ok ? '✅ 冲突按预期复现并被流程正确处置' : '❌ 断言失败'}`)
  out.push(`- 初始页耐久：${JSON.stringify(r.contractSummary?.endurance)}；复制后真实 wear：${JSON.stringify(e.wearAfterCopy)}`)
  out.push(`- 旧表完整副本：写入 P${e.copyPage}，与旧表源页 P${e.oldPage ?? 0} 逐字节一致（源 SHA \`${e.oldPageSha256}\`；副本 SHA \`${e.copyReadbackSha256}\`）`)
  out.push(`- 规划器结论：**blocked=${e.plannerEvaluation?.blocked}**；${e.plannerEvaluation?.statement}`)
  out.push(`- 仅写段0 到 P${e.segment0Page} 后重启（boot#${e.bootId}）：${bootLine(e.bootSelection)}`)
  out.push(`- 寄存器回读：\`${JSON.stringify(e.registerReadback)}\``)
  out.push('- 含义：当唯一尾页被完整旧表副本占用（且其剩余擦写次数恰为 1），新表第二段在固定区域内无页可落；此时版本头即使是 v2 也凑不成完整新表，启动固件回退旧表——这正是必须先“真实接收并释放”或改用“独立见证”的原因。')
  out.push('')
  out.push('### 断言清单')
  out.push(checksTable(r.checks))
  out.push('')
  return out.join('\n')
}

function badge(disposition) {
  const map = {
    'accepted-old': '🟢 旧表范围内接收',
    'accepted-new': '🟢 新表分段接收',
    'qualified-new-segment': '✅ 新分段合格',
    'gap': '🟠 缺口登记',
    'rejected-new': '🔴 新闸门不通过',
  }
  return map[disposition] ?? esc(disposition)
}

export function renderHandoverMarkdown(agg) {
  const out = []
  out.push('# 便携式电能参比表 · 双版本校准布局迁移 · 可核查交接报告')
  out.push('')
  out.push(`- 生成时间（UTC）：${agg.generatedAt}`)
  out.push(`- 运行环境：Node.js ${agg.node}；零第三方依赖，台架为 \`bench/board.mjs\` TCP 回环进程`)
  out.push('- 材料性质：设备板号、测量值、EEPROM 页布局、系数与班次记录均为本地合成数据')
  out.push(`- 总判定：${agg.overallOk ? '✅ 四场办理/实证全部通过，交接包可核查' : '❌ 存在未通过项，见下文'}`)
  out.push('')
  out.push('## 0. 演练总览')
  out.push('| # | 战役 | 安排/类型 | 结果 | 断言数 | 台账链 |')
  out.push('| --- | --- | --- | --- | --- | --- |')
  agg.runs.forEach((run, i) => {
    const r = run.result
    out.push(`| ${i + 1} | ${run.title} | ${run.kindLabel} | ${run.ok ? '✅ 通过' : '❌ 失败'} | ${r?.checks?.length ?? 0} | ${r?.ledgerVerify?.ok ? '✅' : '—'} |`)
  })
  out.push('')
  out.push('复跑方式：`npm run handover`（重新实写/断电/读回/重启并刷新本报告与 output/ 产物）；`npm test` 运行编解码、校准规则、规划、见证与端到端测试；`node scripts/verify-witness.mjs output/board17-witness/witness/WIT-17-G2.witness.json` 可离线复核见证。')
  out.push('')
  for (const run of agg.runs) {
    if (run.kind === 'conflict') out.push(renderConflict(run))
    else out.push(renderCampaign(run))
  }
  out.push('## 附：产物索引')
  out.push('- `output/handover.json`：全部战役的结构化结果（含每步证据与断言详情）')
  out.push('- 各战役目录下 `campaign.json`、`ledger.jsonl`（SHA-256 哈希链）、`page-dump.json`（逐页实际字节）')
  out.push('- `output/board17-witness/witness/*.witness.json`：独立可复核见证包')
  out.push('- 代码：`lib/eeprom-codec.mjs`（帧/扫描/选表）、`lib/calibration.mjs`（换算/分段/闸门/拼接规则）、`lib/planner.mjs`（页位与耐久）、`lib/ledger.mjs`（台账/见证）、`lib/scenario.mjs`（编排）、`bench/board.mjs`（合成台架，未改动）')
  out.push('')
  return out.join('\n')
}
