# 校准 EEPROM 的双版本落盘与交接办理

板卡、各侧测量和存储图均为本地合成材料。使用 Node.js 22.14.0 和内置库（零第三方依赖）。
模拟板可独立启动，由外部来件操作寄存器和字节存储；在台架之上实现了旧定长布局 →
带温漂分段的新两页布局的校准办理、断电恢复、测量接收/缺口说明与可核查交接。

```text
npm run board -- 7560      # 单独启动合成台架（TCP 回环 JSON-line，见《接口.md》）
npm test                   # 31 项测试：编解码/校准规则/页位规划/台账见证/真实台架端到端
npm run handover           # 跑四场战役并生成 output/handover-report.md 与 handover.json
npm run verify-artifacts   # 独立核验 output/ 哈希链与见证包
```

完整业务规则、帧格式、场景映射与产物说明见 **[docs/handover-guide.md](docs/handover-guide.md)**。

## 目录

- `bench/board.mjs`：合成 EEPROM/寄存器台架（既有，未改动）。
- `data/`：板 17 的台架规格 `board.json`、办理约束 `contract.json`（耐久次数、
  新旧 schema、旧报告、新两段系数、时间窗）、班次记录 `shift.json`（不自动回放）、
  初始镜像 `initial.bin`（64B RAM + 64B Flash；P0 为完整旧 v1 页，P1 为 7 字节
  新 v2 掉电残页）。
- `scenario/board-a.json`：板 17 的办理剧本（分段温度范围、掉电演练、来件、试件序列、
  冲突分支）。
- `fixtures/board-b/`：第二套合成板（板号 42、新页面区域 `[1,2]`、不同耐久与代次），
  用于验证同一套办理可重复；`npm run make-fixture-b` 可重新生成其 `initial.bin`。
- `lib/`：`board-client`（台架客户端/进程托管）、`eeprom-codec`（帧/扫描/上电选表）、
  `calibration`（换算/分段/精度闸门/拼接禁止）、`planner`（页位与耐久冲突）、
  `ledger`（哈希链/独立见证）、`scenario`（战役编排）、`report`（报告渲染）。
- `scripts/`：`handover.mjs`（总控）、`verify-artifacts.mjs`、`verify-witness.mjs`、
  `make-fixture-b.mjs`。
- `test/`：单元测试与驱动真实台架进程的端到端测试。
- `output/`：`npm run handover` 生成的交接包（报告、各战役 campaign/ledger/page-dump、
  见证包）。

用另一套放在同目录结构下的合成板数据时，可将数据目录作为台架启动参数
（`node bench/board.mjs 0 <data-dir>`）；办理剧本通过场景描述符的 `dataDir` 指向它。
