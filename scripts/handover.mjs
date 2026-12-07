// 可核查交接总控：依次运行
//   1) 板17 安排一（真实接收旧参数+原始读数 -> 释放旧表）全流程（含掉电恢复）
//   2) 板17 页面冲突实证（旧表完整副本占用唯一尾页 -> 新段无法落位 -> 上电回退）
//   3) 板17 安排二（独立可复核见证）全流程
//   4) 板42 新板号/新页面区域/新校准变更的可重复办理
// 产物写入 output/：handover.json、handover-report.md 及各战役目录。
// 用法：node scripts/handover.mjs [--out output] [--skip-cut]
import { writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { runCampaign, runConflictDemo } from '../lib/scenario.mjs'
import { renderHandoverMarkdown } from '../lib/report.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const outIndex = args.indexOf('--out')
const outDir = resolve(root, outIndex !== -1 ? args[outIndex + 1] : 'output')
const doCut = !args.includes('--skip-cut')
await mkdir(outDir, { recursive: true })

const boardA = resolve(root, 'scenario/board-a.json')
const boardB = resolve(root, 'fixtures/board-b/scenario.json')

const runs = []
async function runNamed(key, title, kindLabel, kind, fn) {
  process.stdout.write(`\n▶ ${title} ...\n`)
  const started = Date.now()
  try {
    const result = await fn()
    const elapsed = ((Date.now() - started) / 1000).toFixed(1)
    runs.push({ key, title, kindLabel, kind, ok: result.ok === true, elapsedSeconds: Number(elapsed), result })
    const failed = result.checks?.filter(c => !c.ok) ?? []
    console.log(`  ${result.ok ? '✅ 通过' : '❌ 失败'}（${elapsed}s，断言 ${result.checks?.length ?? 0}，失败 ${failed.length}）`)
    for (const c of failed) console.log(`    - FAIL ${c.name}: ${JSON.stringify(c.detail)}`)
  } catch (error) {
    const elapsed = ((Date.now() - started) / 1000).toFixed(1)
    runs.push({ key, title, kindLabel, kind, ok: false, elapsedSeconds: Number(elapsed), error: error.message, stack: error.stack })
    console.log(`  ❌ 异常（${elapsed}s）：${error.message}`)
  }
}

await runNamed('board17-release', '板17 · 安排一：接收旧报告参数与原始读数后释放旧表（含掉电恢复）', '办理战役（release）', 'campaign',
  () => runCampaign({ descriptorPath: boardA, outDir: resolve(outDir, 'board17-release'), arrangement: 'release', doCut }))

await runNamed('conflict-board17', '板17 · 页面冲突实证：旧表副本占用唯一尾页时新另一段无法接收', '冲突实证', 'conflict',
  () => runConflictDemo({ descriptorPath: boardA, outDir: resolve(outDir, 'conflict-board17') }))

await runNamed('board17-witness', '板17 · 安排二：独立可复核见证 + 新分段迁移与测量资格', '办理战役（witness）', 'campaign',
  () => runCampaign({ descriptorPath: boardA, outDir: resolve(outDir, 'board17-witness'), arrangement: 'witness', doCut }))

await runNamed('board42-repeat', '板42 · 新板号/新页面/新校准变更的重复办理', '重复办理战役', 'campaign',
  () => runCampaign({ descriptorPath: boardB, outDir: resolve(outDir, 'board42-repeat'), arrangement: 'release', doCut }))

const overallOk = runs.every(r => r.ok)
const aggregate = {
  title: '便携式电能参比表双版本校准布局迁移交接',
  generatedAt: new Date().toISOString(),
  node: process.version,
  root,
  overallOk,
  runs: runs.map(r => ({
    key: r.key, title: r.title, kindLabel: r.kindLabel, kind: r.kind,
    ok: r.ok, elapsedSeconds: r.elapsedSeconds, error: r.error ?? null,
    result: r.result ? sanitize(r.result) : null,
  })),
}

await writeFile(resolve(outDir, 'handover.json'), JSON.stringify(aggregate, null, 2) + '\n')
const markdown = renderHandoverMarkdown(aggregate)
await writeFile(resolve(outDir, 'handover-report.md'), markdown)

console.log('\n==================================================')
console.log(overallOk ? '✅ 全部战役通过' : '❌ 存在失败战役')
console.log(`结构化交接：${resolve(outDir, 'handover.json')}`)
console.log(`可读报告：  ${resolve(outDir, 'handover-report.md')}`)
console.log('==================================================')
process.exit(overallOk ? 0 : 1)

// 聚合 JSON 里去掉过重的内部台账对象（ledger.jsonl 已单独落盘），保留核验结果
function sanitize(result) {
  const clone = { ...result }
  if (clone.ledger) delete clone.ledger
  return clone
}
