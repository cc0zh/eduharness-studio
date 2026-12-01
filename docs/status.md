# 当前状态

- **当前里程碑**　M0–M3 及**教师交互层重构（对话为主 + 持久白板 + 宏观三阶段，Slice 0–3）**已全部收官，仓库进入重构后稳定态（M4 建课联网检索仍搁置，保留 `LessonBasis` 扩展槽位）。新增付费试学或双轨真机裁判须另获预算授权。
- **最后更新**　2026-11-30

## 教师交互层重构验收证据（Slice 0–3）

设计边界与取舍见 [教师交互层重构方案](plans/dialogue-first-refactor.md)。

- **Slice 0（`4cbc1f3`）**：统一裁判投影口径（补齐 `graph-ir` 文本摘要、清除状态噪音），并向模拟学生透传已上屏的 `speak` 动作。
- **Slice 1（`a325db8`）**：落地精简原子回合 Schema（`say[]` + 可选 `board`/`diagram`/`choices`）、`I do / We do / You do` 宏观三阶段与上下文软提醒、数值/收尾护栏加固，以及 `scripts/slice1-metrics.mjs` 量化脚本。
- **Slice 2（前端“1v1 课桌”重构）**：上线常驻对话流（`DialogueFeed`）与持久白板草稿纸（`projectPersistentBoard` / `projectDialogueFeed`），去投影并统一象牙棉纸出版书房视觉；离线浏览器验证（`v2-slice2/redesign/receipt.json`）在 1440×900 与 390×844 下通过 Scene A–D、胶囊防遮挡、0 溢出与打断后刷新 100% 一致性（0 console/page 报错、0 外网请求）。
- **Slice 3（收官门禁）**：全量 `pnpm run check`（静态门禁 + 生产构建 + 单元/集成/Playwright E2E）**385 项通过、0 失败、0 跳过**。
- **授权真机四场景双轨实证（`v2-live-verify`，`f814203` + `eduharness-ts@a1eaf17`）**：沿用 `ab-event-sourced-paired-20261130/` 锁定蓝图跑完 4 场景全集——`C1-transfer`（178.1s / 44 拍 / 16 POST）、`C2-pressure`（188.9s / 49 拍 / 19 POST）、`C3-interrupt`（243.6s / 55 拍 / 26 POST）、`C4-prereq`（193.1s / 47 拍 / 20 POST），**4/4 完赛**，Studio 合计 **81/114 POST 全 200**（DeepSeek 实耗 362,530 tokens ≈ $0.0475）；`eduharness-ts` 双轨裁判（`e2-dual-track-v1`，两批 `v2-dual-track-r1` / `v2-dual-track-r1-ext`）合计 **28/84 次、0 重试**（114,688 requested output tokens），两批 `--verify-run` 均返回 `verified=true`、`complete=true`、`failed=0`；全目录凭据字面扫描 0 命中。
  - **结构与交互指标（对比旧 `main@db5e471` 同款锁定蓝图 4 场景）**：502 为 **0 次**（旧 8 场曾 3 次）；单课重试 `C1/C4=1`、`C2/C3=2`（合计 6 vs 旧 11，`C2/C3` 各超 `≤1` 目标 1 次）；静默丢弃 `highlight=1`（C3）、`unverifiedKeypoint=1`（C4）、`graphFallback=0`；无 board 回合占比 **52.6%**（20/38，旧 0%）；单块板书最大 **139 字 / 0/18 块超 150**（旧 66/69 块超 150、最大 495 字）；老师单条中位数 **207–376 字**（旧 768–1070 字）；硬模板词、第三人称判词、假学生引语及正文封闭问句均为 **0 命中**（旧 19 / 2 / 4 / 0）；选项回合 **2.6%**（仅 `C2` 卡壳二选一 1/38，旧 78.4%）、`you_do` 选项 **0%**（0/17）；单轮耗时 p50 **2.10–2.41s**（旧 5.50–6.24s，降 ~60%）；口语/板书数值冲突 **1/38 (2.6%)**（`C2` 护栏成功拦截重写，未上屏）。
  - **四场景双轨得分与 Chrome 离线复核**：`i_do` 轨合计 **15/16 (93.8%)**（`C1 3/4`、`C2 4/4`、`C3 4/4`、`C4 4/4`），练习轨合计 **14/30 (46.7%)**（`C1 3/6`、`C2 5/8` 拿 `S=1/P=2`、`C3 3/8`、`C4 3/8`）。真实 Chrome `file://` 核验两份双轨 HTML（`dual-track-report.html` / `dual-track-report-c2c3.html`），实测点击 `C1 #4/#12`、`C2 #2/#8`、`C3 #4/#22`、`C4 #2/#6` 均精准高亮定位，0 console error / 0 CSP 违规 / 0 外网请求。
  - **人工抽读与诚实边界**：① 4 段原文均无低级算术硬错（`C2 #16` 主动纠偏学生 `1+(-5)=-3` 为 `-4`，`C3 #16` 准确讲清 `α=0.5` 一步落谷底），但发现 4 处真实瑕疵：`C3 #14` 板书暴露未展开占位符 `{{step1}}`/`{{x1}}`/`{{f1}}`；`C2 #14` 变式边 `B→C=-5` 在标准 Dijkstra 中不会改写已定点（方向应为 `C→B`）；`C1 #12` 迁移题参数算成 76% 打平未严格反转；`C4 #12/#14` 需求措辞与 `WHERE IS NULL` 结果及 `C3 #19/#20`「没再越过谷底」措辞各有轻微松动；② 4 场景均未触发学生主动索要例子/画图（配对项 `N/A`），原件存 `v2-live-verify/`。

收据、SQLite、HTML 报告及截图位于本机 `C:\tmp\eduharness-studio\`；下列证据路径相对此目录。

## M3 验收证据

[M3 归档规格](archive/m3-spec.md)保留双项目收官契约与切片边界。

- **M3-2 / M3-3 / M3-3c（离线闭环与守卫，`dbfb75a`、`9f876a3`、`befdf6a`）**：落地纯引擎 `EvidenceMessage[]` 裁判投影、只读 SQLite 导出 CLI（`pnpm run export:judge`）、4 场景 Playwright 对抗采集与单场景/全局 POST 预算守卫。离线预演 4/4 handoff、跨仓离线验真全通，累计检查 **208 项通过、0 失败、0 跳过**；原件见 `m3/integration/`、`m3/m3-3c/`。
- **M3-3d 授权真机闭环（`live-02`，`befdf6a` + `eduharness-ts@1208959`）**：Chromium 真机驱动 DeepSeek 授课并导出公开对话送入 OpenRouter 真机 6 维裁判（`m3-3-live-01`）。
  - **预算与验真**：Studio **19/114 POST**（全 HTTP 200，输出 token 保守上界 77,824）；`eduharness-ts` 裁判 **12/72 次发出、0 重试**（请求输出 token 上界 49,152）；凭据字面扫描 0 命中。`--verify-run` 返回 `verified=true`、`complete=true`、`settled=2`、`failed=0`；单文件离线 HTML 报告（`m3/live-02/ts-report.html`）经 Chrome `file://` 核验 C2 `#7/#4` 与 C3 `#3/#4` 点击定位高亮，console error / CSP 违规 / 外网请求均为 0。
  - **两格原样结果与护栏实证**：`C2-pressure` 1/8（`support_escalation_and_fading=1`），实证索要答案未泄底、敷衍降级二选一、连续敷衍诚实记 `[要点未验证]`；`C3-interrupt` 2/10（`misconception_repair=1`、`representation_pivot=1`），实证第 1 拍插话干净截断第 2–10 未播拍且零泄入公开投影。
  - **诚实边界与收官结论**：① `C1-transfer`（第 11 拍）与 `C4-prereq`（第 10 拍）因固定脚本正则未命中真模型自由规划题面（如“合并成功率”未写“合计”、先讲 `LEFT JOIN` 行数与“王五”）而主动早停，属脚本驱动局限而非生成崩溃；② `C2` 第 37 拍正文写绕路边权 `−3` 与 `−1`，同页公式与表格写 `1+(-3)+1`，印证与 M2.5 同源的「单页多字段 JSON 跨字段数值漂移」缺口；③ 两格均为中途截断短对话，得分仅证明双项目真评测与验真链路闭环，不作教学质量定论。依收官决策本轮不追加付费修复，缺陷边界如实建档。原件见 `m3/live-02/README.md`。
- **M3 四格追加真评（`live-issue7-judge-02`，2026-11-29）**：对已完成并导出的 C2-pressure、C1-transfer、C3-interrupt、C4-prereq 运行 OpenRouter `e1-binary-v3` 裁判，分别得 **4/8、6/8、5/10、3/6**，合计 **18/32**。4/4 settled、0 failed；24 次请求、98,304 requested output tokens（上限 72 次 / 294,912 tokens）；`--verify-run` 为 `verified=true`、`complete=true`。样本分数仅描述这四段对话，不作为总体教学质量结论。报告与收据见 `m3/live-issue7-merged/`。
  - **人工复核**：四格结课与验真通过不代表内容正确。C2 `#14–16` 的负环包含 `b`，同时保留 `b→t`，却断言负环到不了 `t`；C3 `#8–10` 暴露未展开的提问占位符，并把 `η=0.5` 的一步到达极小值讲成振荡；C4 `#2` 将 3 条匹配和 2 条未匹配的 `LEFT JOIN` 结果写成 4 行而非 5 行。证据见同批 HTML 的公开对话原文。

## M2.5

- **离线门禁（`73dce84`、`27055c0`、`cacb8aa`）**：语义分镜编译沿用白板动作协议；live 非示范课统一按需规划（2–4 要点），刷新与并发不重复规划。`27055c0` 的全量门禁仅用 faux / 本机回环，**174 项通过、0 失败、0 跳过**（收据 `m2.5/check-receipt.txt`）；后续 `cacb8aa` 修复 390px 窄屏插话可用性。[离线验收场景](scenarios.md#m25语义分镜编译)
- **真机完整微课（`27055c0`）**：DeepSeek 跑完贝叶斯筛查首课 `u1-l1`，**81 拍 `completed`**（25/30 POST 全 200，第 6 拍 1 次格式 502 未提交回合），白板、SQLite 与 X-Ray 游标一致。但 81 拍超出 30–45 拍目标，正文写 `10000 − 100 = 9000` 与公式/`calc_verify` 的 `9900` 冲突，回顾误称 90%→99% 翻十倍，原件 `m2.5/live-full/`。
- **离线 UX 审计（`27055c0`）**：零 Key Chromium 1440×900 / 390×844 核验建课、解锁与示范课结课；窄屏插话输入框已于 `cacb8aa` 修复，其余边界（离线自由主题仍为样板、暂停发插话须续播可见、未测实体手机输入法）见 `m2.5/ux-audit/ux-audit.md`。

## M2 验收证据

[M2 归档规格](archive/m2-spec.md)保留原始切片契约。

- **M2-1 / 1b**（`18cc09c`、`8be02fc`）：`pi-ai` faux 模型、loopback CONNECT、内存态 BYOK；OpenRouter / 自定义 Base URI、模型目录与 390px 截图（`m2-1/`、`m2-1b/`）。
- **M2-2 / 2b**（`fb98b93`、`21d1762`）：Teacher Agent 诊断与续讲、护栏、上屏边界；loopback 验证 `calc_verify` 结果回传与 X-Ray（`m2-2/`、`m2-2b/`；早期试学 `604cc2b` 见 `m2-trial/`）。
- **M2-3**（`ef2c03b`、`ea8c41d`）：loopback 动态建课、并发解锁去重、刷新、按点选 `label` 续讲、清 BYOK 后离线续讲（`m2-3/`）。
- **M2-4**（`2379661`，真机基线 `8dfcc27`）：铜版风静态 SVG 与安全降级，零外网预演、模拟 502、Chromium 授权真机全链路（`m2-4/`）。

### M2-4 真机冒烟

- 「三角形面积中的底边与垂高」生成 5 单元 / 15 课节，第 2 节解锁并确认 KaTeX 上屏；两次配图超时均退回文字板书（静态 SVG 由离线联调覆盖）。
- 诊断选项提交后续讲，`last_played_step_id=8` 与记录一致，截断第 9–12 拍、从第 13 拍续讲；刷新恢复同一会话不再请求模型。
- X-Ray 实证自纠偏 1 次、3 个认知诊断、5 个模型耗时与 3 个 `calc_verify` span。本轮 9/20 POST（累计 14/25），0 浏览器外站请求/console error/pageerror；仅作功能冒烟，不代替教学效果评测。

## M1.5 验收证据

- 全量门禁 49 项通过（`m1.5/check-receipt.txt`），三屏 + 铜版图 + 暖石 X-Ray + 390px 截图已人工复看。M2 配图定案为方案 A（静态铜版风 SVG + `static-svg` 白名单消毒），见 [M2 归档规格](archive/m2-spec.md#24-白板配图graph生成机制m15-已定案)。

## M1 验收证据

五个切片全量门禁均退出 0（M1-4 48 项通过、10 张截图人工复看，X-Ray 保留纯文本 LaTeX 供 M3 读取）：

| 切片      | 验收内容                                      | 提交                  | 检查收据                 | 截图目录           |
| --------- | --------------------------------------------- | --------------------- | ------------------------ | ------------------ |
| M1-1      | 示范课直达、轻调研与课程蓝图                  | `e015fa9`             | `m1-1/check-receipt.txt` | `m1-1/`            |
| M1-2 / 2b | 按拍白板演播、翻页、KaTeX 与双示范课 SVG      | `f67be87` / `251d6e4` | `m1-2/` / `m1-2b/`       | `m1-2/` / `m1-2b/` |
| M1-3      | 课堂记录、打断续讲、刷新与重启恢复            | `8db18ea`             | `m1-3/check-receipt.txt` | `m1-3/`            |
| M1-4      | X-Ray 19 题离线质检、跨页高亮、Playwright E2E | `acd5d0f`             | `m1-4/check-receipt.txt` | `m1-4/`            |
