# PostGIS Raster Viewer

面向 PostGIS 的栅格结果视图插件：客户端解码 WKB，提供影像渲染、像元值表格、分波段统计与直方图。

完整的[插件开发指南](https://dbxio.com/cn/docs/plugin-development)（manifest 字段、Host API、调试、打包与市场发布）见官方文档。

## 使用

插件提供两个入口：

- **栅格视图（result-view）**：查询返回 PostGIS raster 时，在结果集切换到「栅格视图」，客户端解码 WKB，提供影像渲染、像元值表格、分波段统计与直方图。
- **工作台（workbench）**：打开「PostGIS Raster Viewer」工作台，可粘贴或从文件载入外部栅格 WKB 数据，或连接数据库执行 SQL 查询，进行完整渲染、统计与直方图分析。

## 数据体量限制

栅格在宿主上下文中以十六进制字符串传输（`ST_AsBinary(rast)` 的文本形式），**1 字节占 2 个字符**，因此可承载的栅格二进制约为字符串上限的一半。下表为保守估计——JSON 转义、`\x` 前缀与行结构还会占用少量空间，实际可承载略低：

| 入口 | 传输上限 | 可承载栅格（二进制，约） |
| --- | --- | --- |
| 栅格视图（result-view） | 宿主上下文约 2 MB | **1 MB** |
| 工作台（SQL 通道 `host.queryData`） | 单次序列化行约 8 MB | **4 MB** |

规避方式：用 `ST_Resample` 降采样、在 SQL 中用 `LIMIT` 限制行数，或改用工作台的 SQL 查询通道取数。

## 开发

UI 采用 Svelte 5 编写，位于 `src/`，由 Vite 构建输出到 `ui/`。核心逻辑保持框架无关，位于 `src/lib/`（Node 自测亦直接引用）。安装依赖后启动 Vite 开发服务器：

```bash
pnpm install
pnpm dev
```

开发服务器直接以 `index.html` 为入口，无宿主环境时进入外部 WKB 输入页，可粘贴或从文件载入栅格 WKB，调试解码、影像渲染、像元值表、统计与直方图，并支持热更新。无需后端、DBX 应用或额外的监听构建；最终集成测试请使用真实 DBX 宿主。`ui/` 为构建产物，不要编辑或提交。

新增渲染模式（如地形晕渲）的三步接入清单见 [AGENTS.md](AGENTS.md#新增渲染模式如地形晕渲)。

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

## 发布

插件通过 GitHub Release 发布，并由官方插件市场 [t8y2/dbx-store](https://github.com/t8y2/dbx-store) 收录：

1. 更新版本：修改 [manifest.json](manifest.json) 的 `version` 与 [CHANGELOG.md](CHANGELOG.md)；商店文案（名称、描述、标签、图标、权限、`releaseNotes`）需要变更时，同步修改 [.dbx-store.json](.dbx-store.json)。
2. 本地验证：`pnpm test` 与 `pnpm build`。
3. 创建并发布 GitHub Release，tag 使用带 `v` 前缀的语义化版本（如 `v0.2.0`），与 `manifest.json` 中的 `version` 对应。

发布 Release 会触发 [plugin-release.yml](.github/workflows/plugin-release.yml)，调用官方可复用工作流构建未签名的 universal `.dbxp`，并将它和 `release-candidates.json` 上传到该 Release。这个 Release 只是审核输入，不是最终安装包。

之后 dbx-store 的同步工作流会读取公开 Release 与 `release-candidates.json`，为已注册插件创建或更新候选 PR（`candidates/<plugin-id>.json`）；维护者审核并运行签名工作流后，签名产物与 `catalog/index.json` 才会进入官方市场，插件作者不接触签名私钥。首次上架需按 [dbx-store 贡献指南](https://github.com/t8y2/dbx-store/blob/main/CONTRIBUTING.md) 提交 `publishers/` 与 `candidates/` 的 PR；`.dbx-store.json` 只用于首次上架元数据或有意更新商店列表。
