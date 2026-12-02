# PostGIS Raster Viewer

面向 PostGIS 的栅格结果视图插件：客户端解码 WKB，提供影像渲染、像元值表格、分波段统计与直方图。

完整的[插件开发指南](https://dbxio.com/cn/docs/plugin-development)（manifest 字段、Host API、调试、打包与市场发布）见官方文档。

## 使用

插件提供两个入口：

- **栅格视图（result-view）**：查询返回 PostGIS raster 时，在结果集切换到"栅格视图"，客户端解码 WKB，提供影像渲染、像元值表格、分波段统计与直方图。
- **工作台（workbench）**：打开 "PostGIS Raster Viewer" 工作台，可粘贴或从文件载入外部栅格 WKB 数据，或连接数据库执行 SQL 查询，进行完整渲染、统计与直方图分析。

## 开发

UI 采用 Svelte 5 编写，位于 `src/`，由 Vite 构建输出到 `ui/`。核心逻辑保持框架无关，位于 `src/lib/`（Node 自测亦直接引用）。安装依赖后启动 Vite 开发服务器：

```bash
pnpm install
pnpm dev
```

开发服务器直接以 `index.html` 为入口，无宿主环境时进入外部 WKB 输入页，可粘贴或从文件载入栅格 WKB，调试解码、影像渲染、像元值表、统计与直方图，并支持热更新。无需后端、DBX 应用或额外的监听构建；最终集成测试请使用真实 DBX 宿主。`ui/` 为构建产物，不要编辑或提交。

## 测试

运行框架无关的单元测试（无需额外安装，仅依赖 Node）：

```bash
pnpm test
```

## 打包

构建 UI 并打包插件（`build` 脚本会先执行 `vite build`，再调用 `dbx-plugin package`）：

```bash
pnpm build
```

产物为 `dist/` 中未签名的 universal `.dbxp` 候选包及配套 `.artifact.json`，内容暂存自 `manifest.json`、`assets/` 与 `ui/`。
