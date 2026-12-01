<div align="center">

# eduharness-studio（Eduharness 课堂）

**面向 1 对 1 交互式学习的受控多轮 Agent 全栈参考实现与 Eval 闭环载体**

[![CI](https://github.com/cc0zh/eduharness-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/cc0zh/eduharness-studio/actions/workflows/ci.yml)
![Node >=22.19.0](https://img.shields.io/badge/Node-%3E%3D22.19.0-339933?logo=node.js&logoColor=white)
![pnpm 10.4.1](https://img.shields.io/badge/pnpm-10.4.1-F69220?logo=pnpm&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)

[真机预览](#真机界面预览) · [为什么不是聊天机器人](#为什么不是普通聊天机器人) · [三层架构](#三层架构与评测闭环) · [30 秒快速体验](#快速开始) · [实测对照与评测闭环](#实测量化对照与评测闭环)

</div>

> **为什么 1 对 1 AI 教学不能做成普通聊天机器人？**
> 气泡对话框天然倾向于“一问就剧透”、算错数仍流畅胡说、学生回一句“懂了”就草草放行，且流式输出中途被打断时极易污染上下文。

**eduharness-studio** 把 AI 1 对 1 教学重构为**两层动态课程结构 + 对话为主的“1v1 课桌”（常驻对话流与持久白板草稿纸）+ `I do / We do / You do` 宏观三阶段与极薄护栏 + 一键 Agent X-Ray 透视**，并与同栈 TypeScript 评测仓库 `eduharness-ts`（双轨裁判 `e2-dual-track-v1` 与 6 维 19 题二元尺子 `e1-binary-v3`，99/99 黄金对拍 0 偏差）组成双项目闭环。

## 真机界面预览

以下均为真实模型驱动的浏览器真机实拍（非离线示范课）：

![真模型动态交互演示：课程蓝图 → 点阵白板翻页 → Agent X-Ray 透视与 6 维质检](docs/assets/live-demo.gif)

|                真模型动态建课蓝图（按需懒生成）                 |                      真机课堂 + Agent X-Ray 同屏透视                       |
| :-------------------------------------------------------------: | :------------------------------------------------------------------------: |
|      ![真模型动态课程蓝图](docs/assets/live-blueprint.png)      |    ![真机课堂与 Agent X-Ray 抽屉](docs/assets/live-classroom-xray.png)     |
|              **模型耗时与 `calc_verify` 工具链路**              |                  **`eduharness-ts` 跨仓真机裁判复核报告**                  |
| ![模型与 calc_verify 工具链路](docs/assets/live-xray-tools.png) | ![eduharness-ts 真机裁判 HTML 复核报告](docs/assets/live-judge-report.png) |

## 为什么不是普通聊天机器人

| 传统 AI 家教常见失效           | Eduharness 的工程护栏与实现                                                                                               |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------------ |
| **开场直接泄底 / 给完整答案**  | `I do / We do / You do` 宏观三阶段与上下文软提醒：示范阶段讲透直觉，练习阶段交还推理权并防泄底，凭验证证据触发要点过关    |
| **学生敷衍回“懂了”就放行**     | 常规回合禁用选择题（`you_do` 永不放行），仅卡壳/敷衍时放行二选一；未获验证证据时不写入内部过关账本，不向学生播报生硬模板  |
| **LLM 幻觉算错数 / 乱画图**    | 内置安全数学工具 `calc_verify` 与展示前数值绑定审计；铜版风静态 SVG（`graph-ir`）经白名单消毒，异常自动降级文字板书       |
| **讲解中途插话导致上下文错乱** | 事件溯源状态机 + 播放器回传已确认上屏的 `last_played_step_id`；插话立即截断未播拍，仅持久化已上屏画面，教师从当前白板续讲 |
| **教学过程黑盒、难以量化复盘** | 默认学生界面零干扰；右上角一键打开 `Agent X-Ray` 工程抽屉，并可只读导出已上屏公开对话送入 `eduharness-ts` 双轨裁判        |
| **密钥落盘与架构腐化**         | 内存态 BYOK（不入浏览器存储、SQLite、日志与报错）；三层导入边界、文档链接与单文件行数由门禁强校验                         |

## 产品体验与两层结构

1. **课程蓝图（Course Blueprint）**：输入任意学习主题，经轻调研生成动态 `课程 → 单元 → 课节` 蓝图；后续课节默认按需懒生成（`locked`），保留 `LessonBasis` 扩展槽位。内置两节精选示范课，零配置一键直达单堂白板课。
2. **单堂白板课“1v1 课桌”（Lesson Session，无 TTS）**：重构为**常驻对话流（`DialogueFeed`）+ 持久白板草稿纸**（默认不每轮清屏），后端以精简原子回合 Schema（必选 `say[]` + 可选 `board` / `diagram` / `choices`）驱动按拍动作流，同步呈现口语对话、≤150 字精简板书、KaTeX 公式、局部高亮与铜版风静态 SVG。
3. **一键 `Agent X-Ray` 工程抽屉**：默认完全隐藏；开启后右侧滑出，实时透视认知诊断、动作流队列、模型与 `calc_verify` 工具耗时、编号公开对话投影（`#1 / #2 / ...`），支持 19 题离线快检与 `#n` 跨页高亮定位。

## 三层架构与评测闭环

```mermaid
flowchart LR
  subgraph Web["apps/web (React 19 + Vite 6 + Tailwind v4)"]
    UI["1v1 课桌：常驻对话流 & 持久白板"]
    XRay["Agent X-Ray 工程抽屉"]
  end

  subgraph Server["apps/server (Node 22 + Hono)"]
    SSE["SSE 动作流 & 内存态 BYOK"]
    DB[("node:sqlite (WAL)<br/>事件溯源 / 仅存已上屏事实")]
    CLI["export:judge 只读导出 CLI"]
  end

  subgraph Engine["packages/engine (纯引擎，零框架/IO耦合)"]
    SM["TypeBox 契约 / 事件溯源状态机 / 宏观三阶段与软提醒"]
    Tools["精简原子回合 / calc_verify / graph-ir SVG 消毒 / 公开投影"]
    Models["models.ts (唯一 @earendil-works/pi-ai 边界)"]
  end

  subgraph Eval["eduharness-ts (同栈评测仓库)"]
    Judge["--judge-only (双轨 e2-dual-track-v1 / 旧轨 e1-binary-v3)"]
    Report["--verify-run 验真收据 & 离线 HTML 复核报告"]
  end

  UI <-->|"SSE / last_played_step_id"| SSE
  XRay <-->|"诊断 / 动作流 / 公开投影"| SSE
  SSE --> DB
  SSE --> SM
  SM --> Tools
  SSE --> Models
  DB --> CLI
  CLI -->|"EvidenceMessage[]"| Judge
  Judge --> Report
```

| 层级         | 目录              | 职责与边界约束                                                                                                                                                                                                              |
| :----------- | :---------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **纯引擎层** | `packages/engine` | TypeBox 契约、事件溯源状态机、精简原子回合（`say[]` / 可选 `board` / `diagram` / `choices`）、`I do / We do / You do` 软提醒、`calc_verify`、`graph-ir` SVG 消毒与公开投影；仅 `src/models.ts` 接入 `@earendil-works/pi-ai` |
| **服务端**   | `apps/server`     | Node 22 + Hono + `node:sqlite` 本地事件溯源持久化、SSE 按拍下发、内存态 BYOK 与只读裁判导出 CLI；严禁导入前端或模型 SDK                                                                                                     |
| **前端**     | `apps/web`        | React 19 + Vite 6 + Tailwind v4 “1v1 课桌”（常驻对话流 + 持久白板草稿纸）与 `Agent X-Ray` 抽屉；仅引用浏览器安全引擎导出                                                                                                    |

## 快速开始

### 1. 30 秒零密钥本地体验（推荐）

需要 Node.js `>=22.19.0`（使用内置 `node:sqlite` 与 `node --test`）及 `package.json` 锁定的 pnpm `10.4.1`：

```bash
pnpm install --frozen-lockfile
pnpm run dev
```

默认零密钥离线运行（无需 `.env`），`pnpm run dev` 会同时启动本地后端（`http://127.0.0.1:3001`）与前端（`http://127.0.0.1:5173`）。打开浏览器即可直接体验两节内置示范课、常驻对话流与持久白板、打断续讲及右上角 `Agent X-Ray` 抽屉。

### 2. 接入真实模型（可选，内存态 BYOK）

- **界面配置**：点击顶栏「模型与自带密钥」，支持 OpenAI、Anthropic、DeepSeek、Moonshot AI、OpenRouter 及自定义 OpenAI-compatible 网关。临时 Key 仅驻留本地服务进程内存，刷新不丢失状态但绝不落盘，清空或重启即回落离线。
- **环境变量**：也可在仓库根 `.env`（参见 `.env.example`）或进程环境中配置供应商原生 Key；完整变量与代理说明见 [运行与排障手册](docs/runbook.md#模型配置m2-1)。

## 实测量化对照与评测闭环

导出最近一轮课堂的已上屏公开对话，供 `eduharness-ts --judge-only` 评分并产出 `--verify-run` 验真收据与单文件离线 HTML 复核报告：

```bash
mkdir -p .tmp
pnpm run export:judge --db data/studio.sqlite --out-dir .tmp/judge-export
```

也可离线零外网预演四场景对抗采集（不发真实模型请求）：

```bash
pnpm run m3:rehearse --out-dir .tmp/m3-rehearsal
```

### 新旧架构真机实测量化对照（`db5e471` vs `f814203`）

同款锁定蓝图四场景对抗真机实测（`C1-transfer`、`C2-pressure`、`C3-interrupt`、`C4-prereq`，Studio `f814203` + `eduharness-ts@a1eaf17`）：

| 实测指标（同款锁定蓝图 4 场景）                           | 旧版 `main@db5e471`       | 新版 `main@f814203`                                                        |
| :-------------------------------------------------------- | :------------------------ | :------------------------------------------------------------------------- |
| **502 报错 / 单课重试合计**                               | 3 次（8 场）/ 11 次       | **0 次**（4/4 完赛，81/114 POST 全 200）/ **6 次**（`C1/C4=1`，`C2/C3=2`） |
| **单轮耗时 p50**                                          | 5.50–6.24s                | **2.10–2.41s**（降约 60%）                                                 |
| **无 `board` 纯对话回合占比**                             | 0%                        | **52.6%**（20/38）                                                         |
| **单块板书长度（超 150 字块数 / 最大）**                  | 66/69 块超限，最大 495 字 | **0/18 块超限，最大 139 字**                                               |
| **老师单条消息中位数**                                    | 768–1070 字               | **207–376 字**                                                             |
| **选项回合占比 / `you_do` 选项占比**                      | 78.4% / —                 | **2.6%**（1/38，仅 `C2` 卡壳二选一）/ **0%**（0/17）                       |
| **模板噪音（硬模板 / 第三人称 / 假引语 / 正文封闭问句）** | 19 / 2 / 4 / 0            | **0 / 0 / 0 / 0**                                                          |
| **口语与板书数值冲突**                                    | —                         | **1/38（2.6%）**（`C2` 护栏拦截重写，未上屏）                              |

- **双轨真机裁判实证（`e2-dual-track-v1`）**：4 场景 DeepSeek 实耗 362,530 tokens（≈ $0.0475）；`eduharness-ts@a1eaf17` 双轨裁判 28/84 次、0 重试，两批 `--verify-run` 均返回 `verified=true`、`complete=true`、`failed=0`。`i_do` 轨合计 **15/16（93.8%）**（`C1 3/4`、`C2 4/4`、`C3 4/4`、`C4 4/4`），练习轨合计 **14/30（46.7%）**（`C1 3/6`、`C2 5/8`、`C3 3/8`、`C4 3/8`）；真实 Chrome `file://` 核验离线 HTML 锚点跳转 0 console / CSP / 外网报错，凭据扫描 0 命中。
- **诚实边界（如实记录）**：仓库当前处于教师交互层重构（Slice 0–3）后的稳定态（M4 建课联网检索仍搁置，保留 `LessonBasis` 槽位）。四格样本分数用于验证双轨闭环与结构改善，不作总体教学质量定论；人工抽读确认 4 段原文无低级算术硬错，但仍发现 4 处真实瑕疵（`C3 #14` 板书暴露未展开占位符 `{{step1}}`/`{{x1}}`/`{{f1}}`、`C2 #14` 变式边方向 `B→C` 应为 `C→B`、`C1 #12` 迁移题参数打平未严格反转、`C4 #12/#14` 与 `C3 #19/#20` 措辞轻微松动），且 4 场景均未触发学生主动索要例子/画图（配对项 `N/A`），详见 [当前状态与收官证据](docs/status.md)。

## 工程门禁与常用命令

首次运行浏览器 E2E 或全量门禁前，需安装 Playwright Chromium：

```bash
pnpm exec playwright install chromium
```

| 命令                     | 用途                                                                                           |
| :----------------------- | :--------------------------------------------------------------------------------------------- |
| `pnpm run check:static`  | 秒级静态门禁（`pre-commit` 自动触发）：三层导入边界 + 文档索引/链接 + 代码卫生 + Biome + `tsc` |
| `pnpm run check:changed` | 日常分层验收：未改前端或全局配置时自动走 `check:fast`，跳过前端构建与 Playwright E2E           |
| `pnpm run check`         | 全量门禁：静态门禁 + 前端构建 + 全部单元/集成测试与 Playwright 浏览器 E2E                      |

## 文档导航

- [Agent 与协作入口（AGENTS.md）](AGENTS.md)
- [文档总索引与防堆放规则](docs/README.md)
- [当前里程碑状态与收官证据](docs/status.md)
- [教师交互层重构方案（Slice 0–3）](docs/plans/dialogue-first-refactor.md)
- [分阶段 E2E 验收场景](docs/scenarios.md)
- [本地运行与排障手册](docs/runbook.md)
- [术语表（两层结构 / 动作流 / X-Ray）](docs/glossary.md)
- [路线图（M0–M3 收官）](docs/plans/roadmap.md)
- [变更历史](docs/history.md)
