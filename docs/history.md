# 变更历史

## 2026-11-30 · 教师交互层重构（Slice 0–3）收官

- 基于 `main@db5e471`（事件溯源与声明式铜版图 IR）完成 Slice 0–3：清理裁判投影并补 `graph-ir` 摘要（`4cbc1f3`）、落地对话优先原子回合与 `I do / We do / You do` 宏观三阶段引擎（`a325db8`）、重构前端为“常驻对话流 + 持久白板草稿纸”无阴影出版书房 1v1 课桌。
- 离线浏览器实录（`v2-slice2/redesign/`）通过 1440×900 与 390×844 全场景及打断刷新一致性检验，全量 `pnpm run check` **385 项通过、0 失败、0 跳过**；同步更新状态与路线图收官。[重构方案](plans/dialogue-first-refactor.md) · [验收证据](status.md#教师交互层重构验收证据slice-03)

## 2026-11-29 · M3 四格追加真评

- 对 C2-pressure、C1-transfer、C3-interrupt、C4-prereq 四段已完成公开对话运行 OpenRouter `e1-binary-v3` 裁判，分别为 **4/8、6/8、5/10、3/6**（合计 18/32）。24 次请求、98,304 requested output tokens；4/4 settled、0 failed，`--verify-run` 返回 `verified=true`、`complete=true`。结果只描述本组样本，不外推为总体教学质量结论。原件见 `m3/live-issue7-merged/`。

## 2026-11-26 · M3 双项目真评测闭环与收官

- 交付纯引擎 `EvidenceMessage[]` 裁判投影与只读 SQLite 导出 CLI（`dbfb75a`）、4 场景对抗预演与单场景/全局 POST 预算守卫（`9f876a3`、`befdf6a`），并在 `eduharness-ts@1208959` 补齐 `--judge-only` 外部公开对话评分入口。
- 完成授权真机首轮 `live-02`：Studio 19/114 POST 全 200，`eduharness-ts` 12/72 次 0 重试、`--verify-run` 通过并在 Chrome 离线核验 HTML 报告 `#n` 高亮，凭据扫描 0 命中。实证 C2 防放水记 `[要点未验证]` 与 C3 插话截断未播拍零泄入；同时如实记录 C1/C4 固定脚本早停与 C2 同页跨字段数值漂移（`−1` vs `1`），依收官决策不追加付费修复，归档 M3 规格并冻结 UI/功能收官。[归档规格](archive/m3-spec.md) · [验收证据](status.md#m3-验收证据)

## 2026-11-26 · M2.5 语义分镜与课节生命周期收口

- 两切片通过离线门禁；真机跑通一次完整结课，但暴露教学内容准确性与微课体量缺口。首次用户离线审计另记窄屏交互边界。[验收证据](status.md#m25)

## 2026-11-25 · M2 真实模型与完整课堂闭环验收

- 交付模型配置、Teacher Agent、自由建课和懒解锁、铜版风静态 SVG 与文字降级。基于 `8dfcc27` 的一次授权 Chromium 真机冒烟完成作答、打断、刷新与 X-Ray 验证；功能证据不替代 M3 教学质量评测。[归档规格](archive/m2-spec.md) · [验收证据](status.md#m2-验收证据)

## 2026-11-24 · M1.5 前端视觉重构、交互升级与配图定案

- 落地「象牙纸 × 浓炭墨 × 焦赭赤陶」出版书房视觉体系，离线采用 `Noto Serif SC` + `Georgia` 衬线标题与现代中文无衬线正文（严禁退回 `SimSun`），7 个基础 UI 原语与三屏全量清零旧冷灰/软件青绿硬编码。[阶段规格](archive/m1.5-spec.md)
- 完成 6 项交互升级：首页去框扉页与温润微圆角输入台、整屏铺开纯净纸面白板与结构化板书渲染（要点/加粗/Booktabs 表）、无 TTS 节拍动效与 `Space`/`→` 快捷键、`ask`/打断焦点互斥、跨页回看横幅与同色系暖石 `Agent X-Ray` 校样抽屉、异步骨架占位。
- 按铜版学术图版画风统一贝叶斯与 Transformer 示范课静态 SVG（零脚本全过 `static-svg` 白名单），拍板 M2 配图采用方案 A 并回填 [M2 规格书](archive/m2-spec.md#24-白板配图graph生成机制m15-已定案)；三屏及 390px 窄屏真实 Chrome 截图复看与全量门禁均通过。[验收证据](status.md#m15-验收证据)

## 2026-11-24 · M1 零密钥离线闭环交付

- 交付从示范课或轻调研进入的白板课堂，支持逐拍演播、翻页、作答、打断续讲与刷新恢复。[阶段规格](archive/m1-spec.md)
- X-Ray 上线六维 19 题离线规则质检与跨页证据联动。Playwright 全链路纳入全量门禁，五个切片验收与阶段独立复核均通过。[验收证据](status.md#m1-验收证据)

## 2026-11-23 · M0 骨架与门禁落地

- 完成产品层级对齐：采用轻量两层动态结构（`课程 → 动态单元 → 按需懒生成课节` + `单堂白板课 → 动态要点`），默认中文界面并保留必要英文技术标签。
- 搭好三层工作区仓库：`packages/engine`、`apps/server`（Hono + `node:sqlite`）、`apps/web`（React + Vite + Tailwind）。
- 落地全套 Day-1 门禁：三层导入边界（`scripts/check-boundaries.mjs`）、文档防堆放（`scripts/check-docs.mjs`）、代码卫生与防膨胀/根目录白名单（`scripts/check-code-hygiene.mjs`）、Biome 统一 Lint/格式化、秒级 `check:static` + `.githooks/pre-commit`（`prepare` 自动配置）、全仓类型检查、前端构建、单元/门禁/M0 E2E 冒烟测试与 GitHub Actions CI。
- 接入轻量 coss ui 外围原语（`@base-ui/react` + Tailwind v4：`Button` / `Badge` / `Input` / `Switch` / `Tabs` / `Sheet` / `Dialog`）与 `@/*` 路径别名；核心白板画布保持手写 Tailwind。
