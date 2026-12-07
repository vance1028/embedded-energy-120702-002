# 便携式电能参比表 · 双版本校准布局迁移 · 可核查交接报告

- 生成时间（UTC）：2026-12-07T16:59:29.842Z
- 运行环境：Node.js v22.14.0；零第三方依赖，台架为 `bench/board.mjs` TCP 回环进程
- 材料性质：设备板号、测量值、EEPROM 页布局、系数与班次记录均为本地合成数据
- 总判定：✅ 四场办理/实证全部通过，交接包可核查

## 0. 演练总览
| # | 战役 | 安排/类型 | 结果 | 断言数 | 台账链 |
| --- | --- | --- | --- | --- | --- |
| 1 | 板17 · 安排一：接收旧报告参数与原始读数后释放旧表（含掉电恢复） | 办理战役（release） | ✅ 通过 | 39 | ✅ |
| 2 | 板17 · 页面冲突实证：旧表副本占用唯一尾页时新另一段无法接收 | 冲突实证 | ✅ 通过 | 10 | ✅ |
| 3 | 板17 · 安排二：独立可复核见证 + 新分段迁移与测量资格 | 办理战役（witness） | ✅ 通过 | 39 | ✅ |
| 4 | 板42 · 新板号/新页面/新校准变更的重复办理 | 重复办理战役 | ✅ 通过 | 36 | ✅ |

复跑方式：`npm run handover`（重新实写/断电/读回/重启并刷新本报告与 output/ 产物）；`npm test` 运行编解码、校准规则、规划、见证与端到端测试；`node scripts/verify-witness.mjs output/board17-witness/witness/WIT-17-G2.witness.json` 可离线复核见证。

## 板17 · 安排一：接收旧报告参数与原始读数后释放旧表（含掉电恢复）

- 结论：✅ 全部断言通过
- 安排：`release`；板号：**17**；数据目录：`/workspace/data`
- 台架：eeprom，RAM 64B / Flash 64B，页 16B，扇区 32B；初始寄存器 {"active":0,"layout":1,"power":1,"board":17}
- 各页剩余擦写次数（contract.endurance）：[0,18,14,1]
- 哈希链台账：✅ 21 条记录链完整

### 班次工单对账（shift.json 为独立现场记录，不自动回放）
- 办理前接收器记录：`{"id":17,"receivedCoefficients":false}`（旧报告参数尚未到达工作站，与初始读回 v1/残页状态一致）
- 工单 `old-report` → 报告 #17 由 CAL-17-L1-G2 原值重解释并归档（见 trace）
- 工单 `new-cal` → 新布局 G3 两段写入区域 [2,3]，生效时刻 49 ≤ deadline 53
- 工单 `fresh` → T=41 先在残表窗口登记缺口，迁移重启后由段1 按新精度办理合格
- 掉电残页独立记录：at=11 page=1 written=7 power=0
- 历史成功选表记录：at=49 `{"active":2,"layout":2}`（本战役复现同构选择）

### 初始上电读回（依据真实字节，不看版本头下结论）
选择 **v1**（layout=1，generation=2，activeSegments=0，源页 [0]）
- 选择寄存器回读：`{"layout":1,"active":0,"board":17}`；台架 boot#1
| 页 | 分类 | 类型 | 实际字节（hex） | 解码 |
| --- | --- | --- | --- | --- |
| P0 | valid-legacy | v1-legacy | `1101022827221505070800000b0c0d0e` | 旧v1 gen2 8系数=[40,39,34,21,5,7,8,0] |
| P1 | invalid | v2-header-invalid | `11020314120e0a0500ffffffffffffff` | 头部疑似 v2 gen3 c=[20,18,14,10]；crc-mismatch+bad-segment-count+segment-index-out-of-range+bad-temperature-range+bad-precision-class+bad-flags |
| P2 | blank | blank | `ffffffffffffffffffffffffffffffff` |  |
| P3 | blank | blank | `ffffffffffffffffffffffffffffffff` |  |

### 旧试测报告的原值重解释
- 报告 #17：板 17，T=22℃，原始读数 [4096,4224]，reportAt=29
- 当时校准：CAL-17-L1-G2（layout=1，generation=2，适用范围 [18,30]，实际生效时刻=17）
- 源页 P0 SHA-256：`11e30ecdb8d5f6c39bee55c15325da656fd8d5e826df0038d66515aaeb1470bd`
- 旧固件实际使用系数 [40,39,34,21]（未启用温漂保留槽 [5,7,8,0]）
- 重算指示值：**364.676**（公式 `E = (raw0*c0 + raw1*c1 + c2*1000 + c3*100) / 1000`）；精度约定：旧定长布局精度（无温漂分段，宽限）（±0.8%）

### 安排一：真实接收 + 释放旧表
- 接收回执 `RCPT-17-R17`，封存哈希 `b2f8f0172cc247903e264cc4115dffa66105b40fc681290e676c737824301739`
- 释放条件满足：已从运行中的台架真实读取 P0 16 字节（含 SHA-256），并收到旧报告原始读数；随后才登记释放。P0 因剩余擦写次数为 0 且是历史物证，保持不擦除。

### 掉电演练与变更恢复（实写 / 断电 / 读回 / 重启）
- 向 P2 写入段帧时 `cutAfter=7`：实际写入 **7** 字节并立即停电（回复 powered=false）。
- 停电后读回被拒（board-off）；重新上电 boot#2，残页实际字节：`11020314120e0affffffffffffffffff`
- 残页头部可辨认（{"board":17,"layout":2,"generation":3,"coeffs":[20,18,14,10]}）但 CRC/段元数据不完整 → 上电选择仍为 **v1**，寄存器回读 `{"layout":1,"active":0}`。

### 新表未完整期间的测量接收与缺口
| 来件 | 温度 | 处置 | 说明 |
| --- | --- | --- | --- |
| intake-low-t22 | 22℃ | 🟢 旧表范围内接收 | 新表未完整生效；温度 22℃ 在旧仪表可证实范围 [18,30] 内，按旧校准接收 |
| fresh-broken | 41℃ | 🟠 缺口登记 | 新分段表未完整/上电未选择 v2，且温度 41℃ 属于独立温漂段 1 [35,53]，旧表范围 [18,30] 不能证实该段 |

### 新两页系数落盘与重启选表
- 实际写入：
  - 段0 → P2：16 字节全写并读回一致；`11020314120e0a0002122202310000ad`；读回 SHA-256 `957acd5fd64b1430446c7b170461e92728f4162e574ff576ad74e05b700ea931`
  - 段1 → P3：16 字节全写并读回一致；`110203060704090102233502310000de`；读回 SHA-256 `106c678becf043d04df75739515dc16e2de3d786ed2e5a0302d217c8e748d4fa`
- 本进程各页真实编程计数 wear：[[2,2],[3,1]]（对照剩余次数 [0,18,14,1]）
- 规划结论：新表 2 段可落入区域 [2,3]（feasible=true）
- 再次停电重启（boot#3）后：选择 **v2**（layout=2，generation=3，activeSegments=2，源页 [2,3]）
- 选择寄存器回读：`{"layout":2,"active":2,"board":17}`（与 shift.json at=49 记录的 {active:2,layout:2} 同构）

### 首个新版测量的资格办理（记录温漂分段 + 新精度）
| 测量 | 温度 | 段 | 原始读数 | 修正指示 | 合成标准 | 误差 | 新等级容差 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| fresh-live（fresh） | 41℃ | 段1 [35,53] | [4210,4320] | 60.4 | 60.4 | 0.0000% | ±0.2% | ✅ 通过 |

> 策略约束：`requiresPiecewise` 的新版测量只能在 layout=2 且选中温漂段后按 ±0.2% 新等级判定；新表未生效时同一请求只能登记为缺口，不得套用旧布局 ±0.8% 精度判通过。

### 同一试件跨温漂段 / 换表观测台账（禁止拼接）
**试件 SP-09** — 合并判定：❌ 不可拼成一次完整有效测量（规则：multi-observation-series+cross-layout-or-calibration-change+cross-temperature-drift-segments+contains-unprovable-gap）
| 观测 | 现场时刻 | 温度 | 校准引用 | 段 | 处置 | 指示值 |
| --- | --- | --- | --- | --- | --- | --- |
| SP09-A（shift.events@at=22） | 22 | 24℃ | CAL-17-L1-G2 | — | 🟢 旧表范围内接收 | 363.9 |
| SP09-B | 44 | 41℃ | CAL-17-L1-G2 | — | 🟠 缺口登记 | — |
| SP09-C | 46 | 19℃ | CAL-17-L2-G3 | 段0 | ✅ 新分段合格 | 172.38 |

- 明确缺口：SP09-B@41℃ 独立段1：新表两页系数完整写入并重启选择 v2 后，对同一请求重新办理测量资格

### 旧报告 → 当时校准的溯源链
`报告#17@29` → `CAL-17-L1-G2`（板 17，layout 1，gen 2，生效时刻 17，范围 [18,30]）→ 源页 P0 SHA-256 `11e30ecdb8d5f6c39bee55c15325da656fd8d5e826df0038d66515aaeb1470bd` → 重算值 364.676。

### 断言清单
| 结果 | 断言 | 失败详情 |
| --- | --- | --- |
| ✅ | initial-boot-selects-legacy-v1 | |
| ✅ | initial-legacy-generation-matches-fixture | |
| ✅ | initial-selection-registers | |
| ✅ | torn-v2-header-not-accepted | |
| ✅ | descriptor-old-report-matches-contract | |
| ✅ | shift-old-report-work-order-maps | |
| ✅ | shift-new-cal-deadline-respected | |
| ✅ | shift-fresh-requires-piecewise-mapped | |
| ✅ | old-page-decodes-v1 | |
| ✅ | old-page-generation | |
| ✅ | release-gate-requires-real-receipt | |
| ✅ | cut-write-reports-actual-bytes | |
| ✅ | cut-write-powers-off | |
| ✅ | board-off-after-cut | |
| ✅ | read-after-cut-blocked | |
| ✅ | power-on-after-cut-increments-boot | |
| ✅ | cut-prefix-bytes-preserved | |
| ✅ | after-cut-new-table-still-incomplete | |
| ✅ | after-cut-registers-fallback | |
| ✅ | intake-intake-low-t22-accepted-old | |
| ✅ | intake-fresh-broken-gap | |
| ✅ | migration-plan-feasible-with-wear-budget | |
| ✅ | segment-0-full-write | |
| ✅ | segment-0-readback-matches | |
| ✅ | segment-1-full-write | |
| ✅ | segment-1-readback-matches | |
| ✅ | written-scan-selects-v2 | |
| ✅ | written-source-pages | |
| ✅ | wear-budget-page-2 | |
| ✅ | wear-budget-page-3 | |
| ✅ | cut-page-wear-counts-interrupted-and-rewrite | |
| ✅ | final-power-on-boot-increment | |
| ✅ | reboot-boot-selects-v2 | |
| ✅ | reboot-selection-registers | |
| ✅ | qualify-fresh-live | |
| ✅ | specimen-live-SP09-C | |
| ✅ | specimen-SP-09-not-merged | |
| ✅ | old-report-traceable-to-actual-calibration | |
| ✅ | ledger-hash-chain-valid | |

> 全部 39 项断言通过；每项断言的完整请求/字节/寄存器证据见同目录 `campaign.json`（或 `conflict-demo.json`）与 `handover.json`。

## 板17 · 页面冲突实证：旧表副本占用唯一尾页时新另一段无法接收

- 结论：✅ 冲突按预期复现并被流程正确处置
- 初始页耐久：[0,18,14,1]；复制后真实 wear：[[3,1]]
- 旧表完整副本：写入 P3，与旧表源页 P0 逐字节一致（源 SHA `11e30ecdb8d5f6c39bee55c15325da656fd8d5e826df0038d66515aaeb1470bd`；副本 SHA `11e30ecdb8d5f6c39bee55c15325da656fd8d5e826df0038d66515aaeb1470bd`）
- 规划器结论：**blocked=true**；完整旧表副本保存到 P3 后，新表另一段系数无可用页：新表仅能落实 1/2 段；冲突：段1@P3:endurance-budget-exhausted
- 仅写段0 到 P2 后重启（boot#2）：选择 **v1**（layout=1，generation=2，activeSegments=0，源页 [0]）
- 寄存器回读：`{"layout":1,"active":0,"board":17}`
- 含义：当唯一尾页被完整旧表副本占用（且其剩余擦写次数恰为 1），新表第二段在固定区域内无页可落；此时版本头即使是 v2 也凑不成完整新表，启动固件回退旧表——这正是必须先“真实接收并释放”或改用“独立见证”的原因。

### 断言清单
| 结果 | 断言 | 失败详情 |
| --- | --- | --- |
| ✅ | conflict-initial-v1 | |
| ✅ | old-copy-write-ok | |
| ✅ | old-copy-byte-identical | |
| ✅ | copy-page-consumed-last-cycle | |
| ✅ | conflict-planner-blocks-second-segment | |
| ✅ | segment0-written | |
| ✅ | conflict-boot-falls-back-v1 | |
| ✅ | conflict-registers-v1 | |
| ✅ | conflict-v2-missing-segment-1 | |
| ✅ | conflict-ledger-valid | |

> 全部 10 项断言通过；每项断言的完整请求/字节/寄存器证据见同目录 `campaign.json`（或 `conflict-demo.json`）与 `handover.json`。

## 板17 · 安排二：独立可复核见证 + 新分段迁移与测量资格

- 结论：✅ 全部断言通过
- 安排：`witness`；板号：**17**；数据目录：`/workspace/data`
- 台架：eeprom，RAM 64B / Flash 64B，页 16B，扇区 32B；初始寄存器 {"active":0,"layout":1,"power":1,"board":17}
- 各页剩余擦写次数（contract.endurance）：[0,18,14,1]
- 哈希链台账：✅ 20 条记录链完整

### 班次工单对账（shift.json 为独立现场记录，不自动回放）
- 办理前接收器记录：`{"id":17,"receivedCoefficients":false}`（旧报告参数尚未到达工作站，与初始读回 v1/残页状态一致）
- 工单 `old-report` → 报告 #17 由 CAL-17-L1-G2 原值重解释并归档（见 trace）
- 工单 `new-cal` → 新布局 G3 两段写入区域 [2,3]，生效时刻 49 ≤ deadline 53
- 工单 `fresh` → T=41 先在残表窗口登记缺口，迁移重启后由段1 按新精度办理合格
- 掉电残页独立记录：at=11 page=1 written=7 power=0
- 历史成功选表记录：at=49 `{"active":2,"layout":2}`（本战役复现同构选择）

### 初始上电读回（依据真实字节，不看版本头下结论）
选择 **v1**（layout=1，generation=2，activeSegments=0，源页 [0]）
- 选择寄存器回读：`{"layout":1,"active":0,"board":17}`；台架 boot#1
| 页 | 分类 | 类型 | 实际字节（hex） | 解码 |
| --- | --- | --- | --- | --- |
| P0 | valid-legacy | v1-legacy | `1101022827221505070800000b0c0d0e` | 旧v1 gen2 8系数=[40,39,34,21,5,7,8,0] |
| P1 | invalid | v2-header-invalid | `11020314120e0a0500ffffffffffffff` | 头部疑似 v2 gen3 c=[20,18,14,10]；crc-mismatch+bad-segment-count+segment-index-out-of-range+bad-temperature-range+bad-precision-class+bad-flags |
| P2 | blank | blank | `ffffffffffffffffffffffffffffffff` |  |
| P3 | blank | blank | `ffffffffffffffffffffffffffffffff` |  |

### 旧试测报告的原值重解释
- 报告 #17：板 17，T=22℃，原始读数 [4096,4224]，reportAt=29
- 当时校准：CAL-17-L1-G2（layout=1，generation=2，适用范围 [18,30]，实际生效时刻=17）
- 源页 P0 SHA-256：`11e30ecdb8d5f6c39bee55c15325da656fd8d5e826df0038d66515aaeb1470bd`
- 旧固件实际使用系数 [40,39,34,21]（未启用温漂保留槽 [5,7,8,0]）
- 重算指示值：**364.676**（公式 `E = (raw0*c0 + raw1*c1 + c2*1000 + c3*100) / 1000`）；精度约定：旧定长布局精度（无温漂分段，宽限）（±0.8%）

### 安排二：独立可复核见证
- 见证包：`/workspace/output/board17-witness/witness/WIT-17-G2.witness.json`
- 封存与独立重算核验：✅ 通过
- 可用 `node scripts/verify-witness.mjs <witness.json>` 脱离台架复核。

### 掉电演练与变更恢复（实写 / 断电 / 读回 / 重启）
- 向 P2 写入段帧时 `cutAfter=7`：实际写入 **7** 字节并立即停电（回复 powered=false）。
- 停电后读回被拒（board-off）；重新上电 boot#2，残页实际字节：`11020314120e0affffffffffffffffff`
- 残页头部可辨认（{"board":17,"layout":2,"generation":3,"coeffs":[20,18,14,10]}）但 CRC/段元数据不完整 → 上电选择仍为 **v1**，寄存器回读 `{"layout":1,"active":0}`。

### 新表未完整期间的测量接收与缺口
| 来件 | 温度 | 处置 | 说明 |
| --- | --- | --- | --- |
| intake-low-t22 | 22℃ | 🟢 旧表范围内接收 | 新表未完整生效；温度 22℃ 在旧仪表可证实范围 [18,30] 内，按旧校准接收 |
| fresh-broken | 41℃ | 🟠 缺口登记 | 新分段表未完整/上电未选择 v2，且温度 41℃ 属于独立温漂段 1 [35,53]，旧表范围 [18,30] 不能证实该段 |

### 新两页系数落盘与重启选表
- 实际写入：
  - 段0 → P2：16 字节全写并读回一致；`11020314120e0a0002122202310000ad`；读回 SHA-256 `957acd5fd64b1430446c7b170461e92728f4162e574ff576ad74e05b700ea931`
  - 段1 → P3：16 字节全写并读回一致；`110203060704090102233502310000de`；读回 SHA-256 `106c678becf043d04df75739515dc16e2de3d786ed2e5a0302d217c8e748d4fa`
- 本进程各页真实编程计数 wear：[[2,2],[3,1]]（对照剩余次数 [0,18,14,1]）
- 规划结论：新表 2 段可落入区域 [2,3]（feasible=true）
- 再次停电重启（boot#3）后：选择 **v2**（layout=2，generation=3，activeSegments=2，源页 [2,3]）
- 选择寄存器回读：`{"layout":2,"active":2,"board":17}`（与 shift.json at=49 记录的 {active:2,layout:2} 同构）

### 首个新版测量的资格办理（记录温漂分段 + 新精度）
| 测量 | 温度 | 段 | 原始读数 | 修正指示 | 合成标准 | 误差 | 新等级容差 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| fresh-live（fresh） | 41℃ | 段1 [35,53] | [4210,4320] | 60.4 | 60.4 | 0.0000% | ±0.2% | ✅ 通过 |

> 策略约束：`requiresPiecewise` 的新版测量只能在 layout=2 且选中温漂段后按 ±0.2% 新等级判定；新表未生效时同一请求只能登记为缺口，不得套用旧布局 ±0.8% 精度判通过。

### 同一试件跨温漂段 / 换表观测台账（禁止拼接）
**试件 SP-09** — 合并判定：❌ 不可拼成一次完整有效测量（规则：multi-observation-series+cross-layout-or-calibration-change+cross-temperature-drift-segments+contains-unprovable-gap）
| 观测 | 现场时刻 | 温度 | 校准引用 | 段 | 处置 | 指示值 |
| --- | --- | --- | --- | --- | --- | --- |
| SP09-A（shift.events@at=22） | 22 | 24℃ | CAL-17-L1-G2 | — | 🟢 旧表范围内接收 | 363.9 |
| SP09-B | 44 | 41℃ | CAL-17-L1-G2 | — | 🟠 缺口登记 | — |
| SP09-C | 46 | 19℃ | CAL-17-L2-G3 | 段0 | ✅ 新分段合格 | 172.38 |

- 明确缺口：SP09-B@41℃ 独立段1：新表两页系数完整写入并重启选择 v2 后，对同一请求重新办理测量资格

### 旧报告 → 当时校准的溯源链
`报告#17@29` → `CAL-17-L1-G2`（板 17，layout 1，gen 2，生效时刻 17，范围 [18,30]）→ 源页 P0 SHA-256 `11e30ecdb8d5f6c39bee55c15325da656fd8d5e826df0038d66515aaeb1470bd` → 重算值 364.676。

### 断言清单
| 结果 | 断言 | 失败详情 |
| --- | --- | --- |
| ✅ | initial-boot-selects-legacy-v1 | |
| ✅ | initial-legacy-generation-matches-fixture | |
| ✅ | initial-selection-registers | |
| ✅ | torn-v2-header-not-accepted | |
| ✅ | descriptor-old-report-matches-contract | |
| ✅ | shift-old-report-work-order-maps | |
| ✅ | shift-new-cal-deadline-respected | |
| ✅ | shift-fresh-requires-piecewise-mapped | |
| ✅ | old-page-decodes-v1 | |
| ✅ | old-page-generation | |
| ✅ | witness-bundle-seal-and-recompute | |
| ✅ | cut-write-reports-actual-bytes | |
| ✅ | cut-write-powers-off | |
| ✅ | board-off-after-cut | |
| ✅ | read-after-cut-blocked | |
| ✅ | power-on-after-cut-increments-boot | |
| ✅ | cut-prefix-bytes-preserved | |
| ✅ | after-cut-new-table-still-incomplete | |
| ✅ | after-cut-registers-fallback | |
| ✅ | intake-intake-low-t22-accepted-old | |
| ✅ | intake-fresh-broken-gap | |
| ✅ | migration-plan-feasible-with-wear-budget | |
| ✅ | segment-0-full-write | |
| ✅ | segment-0-readback-matches | |
| ✅ | segment-1-full-write | |
| ✅ | segment-1-readback-matches | |
| ✅ | written-scan-selects-v2 | |
| ✅ | written-source-pages | |
| ✅ | wear-budget-page-2 | |
| ✅ | wear-budget-page-3 | |
| ✅ | cut-page-wear-counts-interrupted-and-rewrite | |
| ✅ | final-power-on-boot-increment | |
| ✅ | reboot-boot-selects-v2 | |
| ✅ | reboot-selection-registers | |
| ✅ | qualify-fresh-live | |
| ✅ | specimen-live-SP09-C | |
| ✅ | specimen-SP-09-not-merged | |
| ✅ | old-report-traceable-to-actual-calibration | |
| ✅ | ledger-hash-chain-valid | |

> 全部 39 项断言通过；每项断言的完整请求/字节/寄存器证据见同目录 `campaign.json`（或 `conflict-demo.json`）与 `handover.json`。

## 板42 · 新板号/新页面/新校准变更的重复办理

- 结论：✅ 全部断言通过
- 安排：`release`；板号：**42**；数据目录：`/workspace/fixtures/board-b`
- 台架：eeprom，RAM 64B / Flash 64B，页 16B，扇区 32B；初始寄存器 {"active":0,"layout":1,"power":1,"board":42}
- 各页剩余擦写次数（contract.endurance）：[0,2,12,1]
- 哈希链台账：✅ 20 条记录链完整

### 初始上电读回（依据真实字节，不看版本头下结论）
选择 **v1**（layout=1，generation=1，activeSegments=0，源页 [0]）
- 选择寄存器回读：`{"layout":1,"active":0,"board":42}`；台架 boot#1
| 页 | 分类 | 类型 | 实际字节（hex） | 解码 |
| --- | --- | --- | --- | --- |
| P0 | valid-legacy | v1-legacy | `2a01011f1c140f04060902000b0c0d0e` | 旧v1 gen1 8系数=[31,28,20,15,4,6,9,2] |
| P1 | invalid | v2-header-invalid | `2a02021e16100cffffffffffffffffff` | 头部疑似 v2 gen2 c=[30,22,16,12]；crc-mismatch+bad-segment-count+segment-index-out-of-range+bad-temperature-range+bad-precision-class+bad-flags |
| P2 | blank | blank | `ffffffffffffffffffffffffffffffff` |  |
| P3 | blank | blank | `ffffffffffffffffffffffffffffffff` |  |

### 旧试测报告的原值重解释
- 报告 #4201：板 42，T=15℃，原始读数 [3000,3100]，reportAt=20
- 当时校准：CAL-42-L1-G1（layout=1，generation=1，适用范围 [10,28]，实际生效时刻=12）
- 源页 P0 SHA-256：`249a7df3b78c60ec8f48122eeaea426dfddf5293aa860bb9873a1350f47f1870`
- 旧固件实际使用系数 [31,28,20,15]（未启用温漂保留槽 [4,6,9,2]）
- 重算指示值：**201.3**（公式 `E = (raw0*c0 + raw1*c1 + c2*1000 + c3*100) / 1000`）；精度约定：旧定长布局精度（无温漂分段，宽限）（±0.8%）

### 安排一：真实接收 + 释放旧表
- 接收回执 `RCPT-42-R4201`，封存哈希 `b80ac4e9e38bbde7ea88765c1c363a55d2b3c48efafe1522b0799e01a512393f`
- 释放条件满足：已从运行中的台架真实读取 P0 16 字节（含 SHA-256），并收到旧报告原始读数；随后才登记释放。P0 因剩余擦写次数为 0 且是历史物证，保持不擦除。

### 掉电演练与变更恢复（实写 / 断电 / 读回 / 重启）
- 向 P1 写入段帧时 `cutAfter=7`：实际写入 **7** 字节并立即停电（回复 powered=false）。
- 停电后读回被拒（board-off）；重新上电 boot#2，残页实际字节：`2a02021e16100cffffffffffffffffff`
- 残页头部可辨认（{"board":42,"layout":2,"generation":2,"coeffs":[30,22,16,12]}）但 CRC/段元数据不完整 → 上电选择仍为 **v1**，寄存器回读 `{"layout":1,"active":0}`。

### 新表未完整期间的测量接收与缺口
| 来件 | 温度 | 处置 | 说明 |
| --- | --- | --- | --- |
| b-intake-low | 15℃ | 🟢 旧表范围内接收 | 新表未完整生效；温度 15℃ 在旧仪表可证实范围 [10,28] 内，按旧校准接收 |
| b-fresh-broken | 37℃ | 🟠 缺口登记 | 新分段表未完整/上电未选择 v2，且温度 37℃ 属于独立温漂段 1 [30,48]，旧表范围 [10,28] 不能证实该段 |

### 新两页系数落盘与重启选表
- 实际写入：
  - 段0 → P1：16 字节全写并读回一致；`2a02021e16100c00020a1d02370000a6`；读回 SHA-256 `2bf15830a69b614bbbdc46b52fb3c0dcfacb3ac77318563cf626d2d7e011f83b`
  - 段1 → P2：16 字节全写并读回一致；`2a02020805090301021e3002370000d1`；读回 SHA-256 `6b2da05bc532f681ffb2e01d88de20190281b2766d849635d0b1ab1047a493ba`
- 本进程各页真实编程计数 wear：[[1,2],[2,1]]（对照剩余次数 [0,2,12,1]）
- 规划结论：新表 2 段可落入区域 [1,2]（feasible=true）
- 再次停电重启（boot#3）后：选择 **v2**（layout=2，generation=2，activeSegments=2，源页 [1,2]）
- 选择寄存器回读：`{"layout":2,"active":2,"board":42}`（与 shift.json at=49 记录的 {active:2,layout:2} 同构）

### 首个新版测量的资格办理（记录温漂分段 + 新精度）
| 测量 | 温度 | 段 | 原始读数 | 修正指示 | 合成标准 | 误差 | 新等级容差 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b-fresh-live（b-fresh） | 37℃ | 段1 [30,48] | [3300,3400] | 52.7 | 52.7 | 0.0000% | ±0.2% | ✅ 通过 |

> 策略约束：`requiresPiecewise` 的新版测量只能在 layout=2 且选中温漂段后按 ±0.2% 新等级判定；新表未生效时同一请求只能登记为缺口，不得套用旧布局 ±0.8% 精度判通过。

### 同一试件跨温漂段 / 换表观测台账（禁止拼接）
**试件 SP-42** — 合并判定：❌ 不可拼成一次完整有效测量（规则：multi-observation-series+cross-layout-or-calibration-change+cross-temperature-drift-segments）
| 观测 | 现场时刻 | 温度 | 校准引用 | 段 | 处置 | 指示值 |
| --- | --- | --- | --- | --- | --- | --- |
| SP42-A | 15 | 15℃ | CAL-42-L1-G1 | — | 🟢 旧表范围内接收 | 201.3 |
| SP42-B | 52 | 37℃ | CAL-42-L2-G2 | 段1 | ✅ 新分段合格 | 52.7 |

### 旧报告 → 当时校准的溯源链
`报告#4201@20` → `CAL-42-L1-G1`（板 42，layout 1，gen 1，生效时刻 12，范围 [10,28]）→ 源页 P0 SHA-256 `249a7df3b78c60ec8f48122eeaea426dfddf5293aa860bb9873a1350f47f1870` → 重算值 201.3。

### 断言清单
| 结果 | 断言 | 失败详情 |
| --- | --- | --- |
| ✅ | initial-boot-selects-legacy-v1 | |
| ✅ | initial-legacy-generation-matches-fixture | |
| ✅ | initial-selection-registers | |
| ✅ | torn-v2-header-not-accepted | |
| ✅ | descriptor-old-report-matches-contract | |
| ✅ | old-page-decodes-v1 | |
| ✅ | old-page-generation | |
| ✅ | release-gate-requires-real-receipt | |
| ✅ | cut-write-reports-actual-bytes | |
| ✅ | cut-write-powers-off | |
| ✅ | board-off-after-cut | |
| ✅ | read-after-cut-blocked | |
| ✅ | power-on-after-cut-increments-boot | |
| ✅ | cut-prefix-bytes-preserved | |
| ✅ | after-cut-new-table-still-incomplete | |
| ✅ | after-cut-registers-fallback | |
| ✅ | intake-b-intake-low-accepted-old | |
| ✅ | intake-b-fresh-broken-gap | |
| ✅ | migration-plan-feasible-with-wear-budget | |
| ✅ | segment-0-full-write | |
| ✅ | segment-0-readback-matches | |
| ✅ | segment-1-full-write | |
| ✅ | segment-1-readback-matches | |
| ✅ | written-scan-selects-v2 | |
| ✅ | written-source-pages | |
| ✅ | wear-budget-page-1 | |
| ✅ | wear-budget-page-2 | |
| ✅ | cut-page-wear-counts-interrupted-and-rewrite | |
| ✅ | final-power-on-boot-increment | |
| ✅ | reboot-boot-selects-v2 | |
| ✅ | reboot-selection-registers | |
| ✅ | qualify-b-fresh-live | |
| ✅ | specimen-live-SP42-B | |
| ✅ | specimen-SP-42-not-merged | |
| ✅ | old-report-traceable-to-actual-calibration | |
| ✅ | ledger-hash-chain-valid | |

> 全部 36 项断言通过；每项断言的完整请求/字节/寄存器证据见同目录 `campaign.json`（或 `conflict-demo.json`）与 `handover.json`。

## 附：产物索引
- `output/handover.json`：全部战役的结构化结果（含每步证据与断言详情）
- 各战役目录下 `campaign.json`、`ledger.jsonl`（SHA-256 哈希链）、`page-dump.json`（逐页实际字节）
- `output/board17-witness/witness/*.witness.json`：独立可复核见证包
- 代码：`lib/eeprom-codec.mjs`（帧/扫描/选表）、`lib/calibration.mjs`（换算/分段/闸门/拼接规则）、`lib/planner.mjs`（页位与耐久）、`lib/ledger.mjs`（台账/见证）、`lib/scenario.mjs`（编排）、`bench/board.mjs`（合成台架，未改动）
