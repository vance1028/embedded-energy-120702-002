# 校准双布局迁移 · 本地仿真与可核查交接说明

本目录在既有合成台架 `bench/board.mjs`（TCP 回环 EEPROM/寄存器模拟器）之上，
实现了便携式电能参比表从**旧定长系数页（layout 1）**到**带温漂分段的多页新布局（layout 2）**
的校准办理、断电恢复、测量接收/缺口说明与可核查交接。所有板号、测量值、系数、时间均为合成。

## 1. 运行

```bash
npm test                 # 31 项单元/集成/端到端测试（会真实拉起台架进程）
npm run handover        # 跑完整交接战役，刷新 output/handover-report.md 与 output/handover.json
npm run verify-artifacts        # 脱离生产过程，独立核验 output/ 内哈希链与见证包
node scripts/verify-witness.mjs output/board17-witness/witness/WIT-17-G2.witness.json
npm run board -- 7560           # 单独启动台架（端口 7560，数据目录默认 data/）
npm run make-fixture-b          # 重新生成第二套板数据 fixtures/board-b/initial.bin
```

`npm run handover` 依次执行四场战役（每场独立台架进程，退出后台架从原始镜像重启，
与《接口.md》的语义一致）：

| 战役 | 数据 | 内容 | 断言 |
| --- | --- | --- | --- |
| board17-release | `data/`（板17） | 班次工单对账；安排一：真实读 P0 旧页 + 收到报告 #17 原始读数 → 回执/释放；P2 七字节掉电演练与恢复；P2/P3 写入新两段；重启选 `layout=2,active=2`；T=41 段1 新精度合格；试件 SP-09 跨段台账拒拼；旧报告溯源 | 39 |
| conflict-board17 | `data/`（板17） | 页面冲突实证：完整旧表副本写入仅剩 1 次耐久的 P3 → 规划器判定段1 无页；只写段0 后重启，v2 段集合缺段 → 回退 v1 | 10 |
| board17-witness | `data/`（板17） | 班次工单对账；安排二：封存独立可复核见证包（含源页字节/SHA、参数、原始读数、重算值、上电证据与封印），迁移与资格办理同样完成 | 39 |
| board42-repeat | `fixtures/board-b/`（板42） | 新板号、新区域 `[1,2]`、新耐久 `[0,2,12,1]`、新代次 G1→G2：同一套引擎与断言重复办理，P1 掉电+重写恰好耗尽 2 次预算 | 36 |

## 2. EEPROM 帧格式（合成固件约定，见 `lib/eeprom-codec.mjs`）

每页 16 字节。判定完整性**以实际字节 + CRC + 段集合为准**，版本头 `[1]` 只用于辨认。

### 旧布局 v1（固定一页，`schema["1"]={pages:1,q:8}`）

| 偏移 | 字段 | 夹具 P0 实测 |
| --- | --- | --- |
| 0 | boardId u8 | `0x11` = 17 |
| 1 | layout = 1 | `0x01` |
| 2 | generation（校准变更代次） | `0x02` = G2 |
| 3..10 | 8 个系数 q=8 | `[40,39,34,21,5,7,8,0]` |
| 11..15 | 旧固件固定尾 | `[0,11,12,13,14]` |

旧采集固件的换算只用前 4 个仿射参数 `[g0,g1,o0,o1]`；后 4 个是旧布局未启用的温漂保留槽。
旧表适用温度范围由办理规程配置（板17 为 `[18,30]℃`，精度等级 1，±0.8%，不分段）。

### 新布局 v2（每温漂段一页，`schema["2"]={pages:2,q:12}`）

| 偏移 | 字段 | 说明 |
| --- | --- | --- |
| 0 | boardId | 板号 |
| 1 | layout = 2 | 版本头（**不代表完整**） |
| 2 | generation | 变更代次（板17 新表 G3，与 P1 残页头部一致） |
| 3..6 | coeffs[4] | 该段 4 系数 |
| 7 | segmentIndex | 段号 0 起 |
| 8 | segmentCount | 本表总段数（=2） |
| 9/10 | tempLow/tempHigh | 段适用温度闭区间（℃） |
| 11 | precisionClass | 2 = 新分段等级（±0.2%） |
| 12..13 | effectiveAt u16LE | 实际生效逻辑时刻 |
| 14 | flags | 保留（0） |
| 15 | crc8 | 对 [0..14] 的 CRC-8（poly 0x07, init 0x00） |

启动选表 `bootSelect()`：收集同 `(board,generation)` 的有效段帧，必须覆盖 `0..segmentCount-1`
且 CRC/结构全部合法，才选择代次最高的完整 v2；否则回退可读的 v1 固定页。
选中后引擎把结果写入台架寄存器 `layout` 与 `active`（`active` = 温漂段数：旧表 0、新表 2）
并 `reg-read` 回读取证——与 `data/shift.json` 中 at=17 `{active:0,layout:1}`、
at=49 `{active:2,layout:2}` 的班次记录同构。

夹具 `data/initial.bin` 的 P1 是 at=11 那次 `page:1, written:7, power:0` 的残页：
前 7 字节 `11 02 03 14 12 0e 0a` = 板17/G3/段0 系数 `[20,18,14,10]`，
其余字节使 CRC 与段元数据校验失败；它在整场演练中始终被识别为残页、不会被当作完整新表。

## 3. 业务规则落地位置

- **校准记录三要素**（板号 + 适用范围 + 实际生效时刻）：`lib/scenario.mjs` 构造的
  `calRecord` / `newCalRecord`（`calId = CAL-<board>-L<layout>-G<gen>`，含 `scope` 与
  `effectiveAt`、源页 SHA-256），写入哈希链台账；旧报告 #17 经 `trace` 可查到
  `CAL-17-L1-G2` 与 P0 字节哈希。
- **跨两页与部分写**：`lib/eeprom-codec.mjs` 的 `decodeV2SegmentFrame/collectV2Tables/bootSelect`；
  引擎的 cutAfter 演练真实制造 7 字节截断、`board-off` 读拒绝、重启读回与整帧恢复。
- **剩余擦写次数影响位置**：`lib/planner.mjs` 用 `contract.endurance[p] − 本进程 inspect wear`
  计算余量并在写入前做区域分配；写入后用真实 wear 断言（板17 P3 恰用满 1 次；板42 P1
  掉电+重写共 2 次恰等于预算 2）。
- **旧报告按原值重解释**：`lib/calibration.mjs#reinterpretOldReport` 用 P0 实际系数与
  报告自带 raw `[4096,4224]` 重算（=364.676）。shift 日志 at=22 的 `[4100,4200]`
  是独立现场观测，只作交叉引用，不替换报告原始读数。
- **新表失败时的接收与缺口**：`classifyIntake` —— 旧表范围 `[18,30]` 内的 T=22 来件按
  旧校准接收；T=41 属新段1 `[35,53]` 而新表未完整 → 只收原始读数并登记
  `unprovable-segment-gap`，给出补救路径（两页写全+重启后对同一请求重办资格）。
- **跨温漂段换表不得拼接**：`evaluateSpecimenMerge` 对试件 SP-09 的三条观测
  （T24 旧 G2 / T41 缺口 / T19 新 G3 段0）返回 `mergeable:false, mergedMeasurement:null`
  及全部冲突原因；报告按分段台账列示并声明缺口。
- **新版测量不得套用旧精度**：`qualifyNewMeasurement` 强制选段并使用等级 2（±0.2%）；
  同一 `fresh` 请求在迁移前是缺口、迁移后 T=41 段1 以 `[6,7,4,9]` 得 60.4 对标准 60.4
  零误差通过。测试还证明错用段0 系数得 176.96，新闸门必失败。
- **两种安排**：
  - 安排一 `release`：`canReleaseOldTable` 闸门要求“真实页读（16B+SHA256）”与“报告原始读数”
    同时具备，才写回执并登记释放；P0 因耐久 0 且为物证不擦除。
  - 安排二 `witness`：`lib/ledger.mjs#buildWitnessBundle` 生成自包含见证包（参数、源页
    hex/SHA、raw、重算值、上电证据、域分离封印），`verify-witness` / `verify-artifacts`
    可脱离台架复核；篡改任一内容都会使封印或字节哈希核验失败（有测试）。
- **页面冲突**：`runConflictDemo` 用真实台架复现题述条件——P3 耐久仅 1，写入与 P0
  逐字节相同的完整旧表副本后 wear P3=1、余量 0，规划器判定固定区域 `[2,3]` 的段1
  无页可落；再写段0 并重启，选表仍为 v1。

## 4. 产物

```
output/
  handover.json                 # 四场战役结构化结果（含每步证据与全部断言详情）
  handover-report.md            # 人读交接报告（中文）
  board17-release/{campaign.json,ledger.jsonl,page-dump.json}
  conflict-board17/{conflict-demo.json,ledger.jsonl}
  board17-witness/{campaign.json,ledger.jsonl,page-dump.json,witness/WIT-17-G2.witness.json}
  board42-repeat/{campaign.json,ledger.jsonl,page-dump.json}
```

`ledger.jsonl` 是 SHA-256 哈希链（每条含 seq/prevHash/hash）；`page-dump.json` 保存
初始/掉电后/重启后逐页字节与解码。台架进程退出后内存状态消失，因此所有“真实已写字节”
都以读回字节、SHA-256、wear 快照和寄存器回读形式固化在上述产物中。

## 5. 代码地图

| 文件 | 职责 |
| --- | --- |
| `bench/board.mjs` | 既有合成台架（未改动）：TCP JSON-line、RAM/Flash、页编程、cutAfter 断电、擦除、重启、wear |
| `lib/board-client.mjs` | 协议客户端 + 台架子进程托管 |
| `lib/eeprom-codec.mjs` | v1/v2 帧编码解码、CRC-8、整片扫描、v2 段集合汇总、上电选表 |
| `lib/calibration.mjs` | 换算公式、分段选择、精度闸门、旧报告重解释、接收分类、拼接禁止规则 |
| `lib/planner.mjs` | 耐久余量、页清单、固定区域/贪心分配、旧表副本冲突评估、释放闸门 |
| `lib/ledger.mjs` | 哈希链台账、稳定序列化、见证包封存与核验 |
| `lib/scenario.mjs` | 战役与冲突实证编排（被 CLI 与端到端测试共用） |
| `lib/report.mjs` | Markdown 交接报告渲染 |
| `scripts/handover.mjs` | 总控 CLI |
| `scripts/verify-artifacts.mjs` / `verify-witness.mjs` | 交接包独立核验 |
| `fixtures/board-b/` | 第二套合成板（板42）数据与场景描述 |
| `test/*.test.mjs` | 31 项测试（含 4 个真实台架端到端战役） |
