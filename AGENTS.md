# AGENTS.md

DBX 插件：PostGIS 栅格结果视图。客户端解码 WKB Raster，提供影像渲染、像元值表格、分波段统计与直方图。插件开发指南见 https://dbxio.com/cn/docs/plugin-development

## 常用命令

```bash
pnpm install    # 安装依赖
pnpm dev        # 启动 Vite 开发服务器（无宿主环境时进入外部 WKB 输入页，支持热更新）
pnpm dev:host   # 启动 dbx-plugin dev 宿主（需全局安装 @dbx-app/plugin-cli，Node 22+；自动 build:dev 后监听重建，在沙箱 iframe 中带宿主桥调试）
pnpm test       # 框架无关单元测试（node tools/selftest.mjs，仅依赖 Node，零额外安装）
pnpm build      # vite build 输出到 ui/，再调用 dbx-plugin package 打包 dist/ 中的 .dbxp 候选包
```

## 架构

- **双入口单 bundle**：result-view 与 workbench 共用 `ui/index.html` 入口。`src/main.js` 根据宿主上下文引导——含结果行时进 `src/Workbench.svelte`（三栏工作台），否则进 `src/InputPage.svelte`（外部 WKB 输入）。两页各自动态 import，互不进入对方 bundle。
- **核心逻辑框架无关**：`src/lib/*.mjs` 不依赖 Svelte，Node 自测直接引用：
  - `wkb-raster.mjs` — WKB Raster 解码（线上格式：61 字节头 + 逐波段 pixtype/nodata/像素数据）、统计、坐标换算
  - `raster-render.mjs` — 单波段 / RGB 合成 RGBA 渲染、色带（RAMPS）
  - `analyze.mjs` — 结果集分析、栅格构建
  - `budget.mjs` — 解码体量预算（DECODE_MAX_CELLS / DECODE_MAX_BYTES）
  - `host.mjs` — DBX 宿主桥（`window.dbxPlugin`）的防御式封装
- **Svelte 组件**：`src/components/`（ImageView、PixelGridView、BandStats、Histogram 等）。
- **共享工具**：`src/shared.mjs`（渲染模式描述符表 `RENDER_MODES`、拉伸区间、探针文本）、`src/i18n.mjs`（界面中文文案）。
- **测试**：`tools/selftest.mjs` 严格按 pg/src/codec/raster.rs 的线上格式拼字节构造用例，覆盖解析、渲染、分析、预算各层。

## 新增渲染模式（如地形晕渲）

渲染由「模式描述符表 + 单一选项对象」驱动：模式差异集中在纯函数与描述符，影像视图、
探针、PNG 导出与预览链路都不随模式变化。接入新模式的完整清单只有三步。

1. **纯渲染函数** — `src/lib/raster-render.mjs`：入参 raster + 选项，返回
   `{ width, height, data: Uint8ClampedArray }`，不触碰 DOM（可直接被 Node 单测断言）。
   逐像元直接写入输出缓冲、零中间分配；无效像元（NaN / nodata / 业务哨兵值 / 该模式
   自身判定的不可渲染像元）一律输出 alpha=0 全透明。
2. **注册描述符** — `src/shared.mjs` 的 `RENDER_MODES` 追加一项：
   ```js
   hillshade: {
     channels: 1,                        // 探针展示几条像元值
     picks: (options) => [options.band ?? 0], // 参与渲染的波段索引（renderedBandIndices 据此 clamp 去重）
     render(raster, options) { /* → RGBA 或 null */ },
   }
   ```
   `renderCurrentToRGBA` 与 `renderedBandIndices` 查表分发，未知模式返回 `null`；
   影像视图、探针、导出无需改动。
3. **控件分支** — `src/components/RenderControls.svelte`：`MODE_OPTIONS` 追加下拉项
   （文案加到 `src/i18n.mjs` 的 zh / en），模板追加一段 `{:else if …}` 放该模式专属控件。
   切到非单波段模式时 custom 拉伸会自动回落 Min–Max，无需在分支里重复处理。

**选项对象**：模式私有参数加在 `Workbench.svelte` 的 `render` 状态里（例如
`hillshade: { band: 0, azimuth: 315, altitude: 45, zFactor: 1 }`），由 `renderOptions`
派生快照统一传给影像、探针与导出——不要在组件间新增平铺参数。

**语义约定**：无效像元透明；`stretchRange` 的拉伸目前只作用于单波段与 RGB 各通道；
直方图 / 统计面板跟随 `statsBand`（RGB 取 R 通道），新模式需确认其跟随波段；
`customRange` 仅属于单波段。`tools/selftest.mjs` 需为该模式补纯函数用例（含无效像元
透明、越界钳位、与单波段/合成的等价关系），描述符自洽与未知模式返回 `null` 由既有断言覆盖。

**晕渲的额外注意点**：梯度换算需要 `scaleX / scaleY` 与 SRID（地理坐标下坡度失真，
Z 因子须按分辨率归一）；nodata 邻居会造成边缘黑边，应按有效邻居数决定是否透明；
若要与色带叠加，先复用 `renderBandToRGBA` 再乘算晕渲亮度，不要重写色带采样。

## 关键约束

- `ui/` 是构建产物，**不要编辑或提交**。
- Vite `base: "./"`（相对路径），DBX 沙箱以静态文档加载，勿改为绝对路径。
- 宿主桥可能不存在、可能是旧版 Host API、用户可能随时撤销数据授权——对 `host.mjs` 的一切访问必须降级而非崩溃（参见 `PLUGIN_DATA_ACCESS_NOT_GRANTED`）。
- 真实宿主沙箱里白屏无法排障：未捕获异常需兜底为页面内可见横幅（见 `src/main.js` 的 `showBootError`），新增顶层逻辑时保持该行为。
- 本地调试用 `pnpm dev` 或 `tools/preview.html`（后者通过 `window.parent.__dbxBridge` 注入模拟桥）；最终集成测试必须用真实 DBX 宿主。
- 无后端、无额外监听构建；依赖仅 Svelte 5 + Vite 7，保持精简。

## 发布流程（摘要）

1. 更新 `manifest.json` 的 `version` 与 `CHANGELOG.md`；商店文案变更时同步 `.dbx-store.json`（若存在）。
2. 本地验证：`pnpm test` 与 `pnpm build`。
3. 发布 GitHub Release，tag 为带 `v` 前缀的语义化版本（如 `v0.2.0`），与 `manifest.json` 的 `version` 对应；Release 工作流自动构建未签名 `.dbxp` 并上传。
