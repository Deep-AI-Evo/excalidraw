# Lesson 1 任务日志 —— 在 Excalidraw 白板中嵌入可运行的 VS Code

> 学生：Deep-AI-Evo（deepaievo@foxmail.com）
> 交付地址：https://deepaievo.builder.openlabs.live
> 仓库：https://github.com/Deep-AI-Evo/excalidraw（fork，分支 master）
> 记录日期：2026-12-11

## 1. 我给 agent 出的题

按简报第 7 节的模板出题（ZCode 作为我的 Code Agent）：

> **目标**：加一个「VS Code」工具栏按钮，点击后在白板上放置一个能用的 VS Code。
> **背景**：VS Code 是跑在 OpenLabs 沙箱里的 code-server；后端是 Cloudflare Worker（本作业按 12-11 邮件用 Cloudflare 替代 Vercel）；token 在 `OPENLABS_TOKEN`。
> **约束**：token 只留在服务端（Worker secret），绝不进前端代码或 Git；不改动白板现有保存格式。
> **验收**：新白板点按钮 → 30 秒内出现可用编辑器 → 建 hello.py 跑出 hello → 元素刷新后还在。
> **先给计划**：改哪些文件、每步怎么验证。等我确认再动手。

## 2. Agent 做了什么（改动清单）

提交记录：`3ca4b6c`（后端 API）→ `754e8c0`（前端按钮 + 白名单）。

| 文件 | 改动 |
|---|---|
| `worker/index.js`（新增） | 后端 API：`GET /api/vscode`（开机→等就绪→查/装 code-server→返回预览链接）、`GET /api/health`、`GET /api/vscode-frame`（302 到最新预览链接，元素稳定链接指向它） |
| `wrangler.jsonc`（新增） | Cloudflare 部署配置：`main` 指向 worker、assets 目录 `excalidraw-app/build`、`run_worker_first: ["/api/*"]`、`workers_dev: true` |
| `excalidraw-app/components/VSCodeButton.tsx`（新增） | 右上角按钮：调 `/api/vscode` → `restoreElements` 构造 embeddable 元素 → `updateScene` 放到视口中心；元素 link 存**同源稳定链接** `/api/vscode-frame` |
| `excalidraw-app/App.tsx` | `<Excalidraw>` 增加 `renderTopRightUI`（按钮）和 `validateEmbeddable`（放行我们的域名，其余回落默认白名单） |
| `packages/element/src/embeddable.ts` | 白名单扩展：`ALLOWED_DOMAINS` 与 `ALLOW_SAME_ORIGIN` 增加 `*.builder.openlabs.live`、`*.daytonaproxy01.net` |
| `excalidraw-app/vite.config.mts` | dev 代理 `/api` → 线上 Worker（本地开发无需密钥） |

**核心设计（应对预览链接 1 小时过期 + 机器自动停机）**：元素存的不是会过期的预览 URL，而是同源的 `/api/vscode-frame`；iframe 每次加载它都会被 302 到一条全新链接，机器停了会在返回链接前自动开机。刷新持久化（验收 #5）因此天然成立。

## 3. 我怎么审查和验收的

每一步都本机/线上实测，不全信 agent 汇报：

- **沙箱层**：`status`（确认配额/机器状态）→ `create` → 浏览器打开预览链接亲眼看到 code-server → `hello.py` 跑出 hello
- **部署层**：`curl` 线上地址对比 `<title>`；本地构建与线上 `index.html` 的 chunk 指纹逐字节比对（排查缓存问题时做的）
- **API 层**：`curl /api/health`（`{"ok":true}`）、`curl -I /api/vscode-frame`（`302` + Location 指向沙箱链接，且在机器停机状态下验证了自动开机）
- **端到端（对照 5 条验收标准）**：
  1. 打开网址 → 白板 + 右上角「⌘ VS Code」按钮 ✅（截图）
  2. 点按钮 → 元素出现在画布中央 → 单击激活 → 白板内渲染出完整 code-server ✅（截图）
  3. 白板内终端 `echo 'print("hello")' > hello.py && python3 hello.py` → 输出 `hello` ✅（截图）
  4. `python3 -m http.server 9000` 运行（code-server 弹出端口转发提示）→ `Ctrl+C` → `Keyboard interrupt received, exiting.` ✅（两张截图）
  5. 刷新整页 → 元素仍在 → iframe 自动重新激活 → code-server 内 `hello.py` 完好 ✅（截图 + DOM 检查）

**打回/返工记录（agent 犯的错，我要求修复的过程）**：
1. `run_worker_first` 写在 wrangler.jsonc 顶层 → wrangler 警告字段位置错误 → 移入 `assets` 块
2. 只改了 `ALLOW_SAME_ORIGIN` → 部署后 sandbox 属性不变 → 逐层排查（本地构建含新串 ✓、线上 chunk 指纹一致 ✓）发现本版本 `matchHostname` 在参数为 Set 时**检查的是 `ALLOWED_DOMAINS` 而非传入集合**（上游行为怪异）→ 两个集合都补上
3. 修复部署后页面仍旧代码 → 定位到 **Excalidraw 的 PWA Service Worker 旧缓存**在供旧版本 → 注销 SW、清 Cache Storage 后生效
4. 首次自动打字时终端未就绪丢字符 → 等 shell 提示符出现后再输入

## 4. 沉淀的规则（已写入仓库 CLAUDE.md）

1. Cloudflare Workers：`run_worker_first` 属于 `assets` 块，不是顶层字段
2. Excalidraw 嵌入白名单：本仓库 `matchHostname` 对 Set 参数检查的是 `ALLOWED_DOMAINS`；要放行自定义域名且需要存储/登录的 iframe，`ALLOWED_DOMAINS` 和 `ALLOW_SAME_ORIGIN` 都要加
3. Excalidraw 是 PWA：前端改动部署后，浏览器端必须注销 Service Worker 并清 Cache Storage 才能验到新版本（或等 SW 自行更新后二次刷新）
4. 长驻服务在沙箱 API 里必须 `background: true`（前台命令最多 120s）
5. 元素持久化：板上只存稳定链接/事实，绝不存 1 小时过期的预览 URL
6. token 纪律：只在 Worker secret；不进代码/Git/前端/对话

## 5. 已知限制与改进方向（改卷人问题预案）

- **`--auth none` + 无鉴权 API 的安全边界**：拿到白板地址的人都能触发开机并共享这台机器与每日 3 小时配额——这是「一人一机」沙箱模型的既有现实。本次作业的处理：稳定链接只出现在用户自己的白板里（白板内容存浏览器本地，不公开）。改进方向：Worker 侧加访问口令/签名 URL、按用户鉴权、多机调度。
- code-server 以 `--auth none` 运行，预览链接即钥匙、1 小时有效；泄露爆炸半径 = 一台课业机器，配额每日重置兜底。
- 未做（简报明示超出范围）：MCP 集成进产品、多人协作、登录系统。

## 6. 事后记录（2026-12-12）：老师验收遇到 429

老师打开地址点「VS Code」时报 `sandbox POST /sandbox -> 429 daily_limit`。原因：沙箱平台每人每天累计开机 3 小时（UTC 0 点 = 北京 8 点重置），当天配额已被开发调试与多次验收耗尽，属平台既定规则（简报错误表 429），非作业缺陷。次日语额重置后实测全链路恢复正常。

改进：Worker 对 429 增加了友好处理——`/api/vscode-frame` 和 `/api/vscode` 返回带恢复时间的中英文提示页（commit `a8b3a46`），替代裸 JSON/白屏。使用建议：用完关闭 VS Code 标签页，机器空闲 30 分钟自动停机（停机不计时），就不会挤占当天的验收窗口。
