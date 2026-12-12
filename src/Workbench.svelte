<script>
  /**
   * PostGIS Raster Viewer — DBX result-view 工作台（三栏）。
   *
   * 快照契约：context = { result: { columns, rows, truncated }, connectionId,
   * database, schema, sql }。没有列类型，靠 lib/analyze.mjs 从值嗅探。
   * 布局：左 = 栅格数据集列表（每个 raster 单元格一条）；中 = 影像 / 像元值表
   * 两个视图页签；右 = 元数据、渲染调整（模式/波段/色带/RGB 通道/拉伸）、
   * 当前波段直方图（按需计算）、波段统计。
   * 工具栏「重新取数」经 host.queryData（host.data:read）原样重跑原查询——
   * 不对 SQL 做降采样改写；栅格超出客户端解码预算时不解码、仅提示。
   *
   * #workbench 根节点必须保持 flex:1 + min-height:0（见 app.css），
   * 否则像元值表的滚动高度链失效。
   */
  import { onMount } from "svelte";
  import { onContext, canQueryData, queryData, canFileTransfer, saveBytes, DataAccessError } from "./lib/host.mjs";
  import { analyzeResult, buildRasters } from "./lib/analyze.mjs";
  import { decodeCached } from "./lib/raster-cache.mjs";
  import { isDecodeOverBudget } from "./lib/budget.mjs";
  import { overlayScrollbar } from "./lib/overlay-scrollbar.mjs";
  import { tr } from "./i18n.mjs";
  import {
    makeProbeText, renderedBandIndices, renderCurrentToRGBA, stripTrailingSemicolon,
    datasetName, parseInvalidValues,
  } from "./shared.mjs";
  import {
    worldFileText, buildExportJson, buildStatsMarkdown, exportBaseName,
  } from "./lib/export.mjs";
  import DatasetList from "./components/DatasetList.svelte";
  import ImageView from "./components/ImageView.svelte";
  import PixelGridView from "./components/PixelGridView.svelte";
  import MetaPanel from "./components/MetaPanel.svelte";
  import RenderControls from "./components/RenderControls.svelte";
  import Histogram from "./components/Histogram.svelte";
  import BandStats from "./components/BandStats.svelte";
  import ViewToolbar from "./components/ViewToolbar.svelte";

  let { context = null } = $props();

  let ctx = $state(null);        // 宿主上下文（result + 连接信息）
  let rasters = $state([]);      // buildRasters 输出
  let index = $state(-1);        // 当前选中数据集
  let dataset = $state(null);   // 当前选中数据集对象
  let raster = $state(null);    // decodeRasterWkb 输出；null = 未解码（过大或失败）
  let metaSource = $state(null); // 元数据面板数据源（解码输出或头部嗅探，字段同构）
  /**
   * 渲染选项（模式 + 各模式共享/私有参数），与 RENDER_MODES 描述符一一对应。
   * 子组件原地改写本对象（$state 深层代理），新增模式（如地形晕渲）在此加字段，
   * 例如 hillshade: { band: 0, azimuth: 315, altitude: 45, zFactor: 1 }。
   */
  let render = $state({
    mode: "single",        // "single" 单波段色带 | "rgb" 三通道合成
    band: 0,               // 单波段模式使用的波段
    rgb: { r: 0, g: 1, b: 2 }, // RGB 模式三通道波段索引
    ramp: "gray",
    stretch: "minmax",
    customRange: null,     // 直方图框选应用的拉伸区间 [lo, hi]；null = 未使用
    invalidValues: "",     // 附加无效值（逗号分隔），与 nodata 一样渲染为透明
  });
  let view = $state("image");   // "image" | "grid"
  let noticeMsg = $state(null);  // { text, danger }；danger=false 为成功提示，走右上角 toast 自动消失
  let noticeTimer = null;        // toast 自动消失计时器；每次更新前先清，防旧计时器误清新消息
  let emptyState = $state(null); // { title, body, hint }
  let refreshing = $state(false);
  let probeText = $state("");
  let selectedCell = $state(null); // 影像视图选中的像元 {col, row}；null = 未选中
  let jumpCol = $state("");
  let jumpRow = $state("");
  let decimals = $state(1);
  let gridView = $state(null);  // PixelGridView 实例（bind:this）

  /** RGB 三通道按当前栅格波段数 clamp（换数据集后旧索引可能越界）。 */
  const rgb = $derived.by(() => {
    const last = Math.max(0, (raster?.numBands ?? 1) - 1);
    const clamp = (i) => Math.min(Math.max(0, Number.isFinite(i) ? Math.round(i) : 0), last);
    return { r: clamp(render.rgb.r), g: clamp(render.rgb.g), b: clamp(render.rgb.b) };
  });
  /** 哨兵值集合在顶层解析一次，各子组件（渲染/直方图/标注）共享，替代逐处 parseInvalidValues。 */
  const invalidSet = $derived(parseInvalidValues(render.invalidValues));
  /** 渲染选项快照：影像、探针、导出共用（rgb 已 clamp、invalidSet 已解析）。 */
  const renderOptions = $derived({
    mode: render.mode, band: render.band, rgb, ramp: render.ramp,
    stretch: render.stretch, customRange: render.customRange, invalidSet,
  });
  /** 探针读数行只显示当前渲染波段（单波段一个，RGB 三通道去重）。 */
  const probeBands = $derived(renderedBandIndices(raster, renderOptions));
  /** 直方图 / 统计面板跟随的波段：RGB 模式取 R 通道。 */
  const statsBand = $derived(render.mode === "rgb" ? rgb.r : render.band);
  /** 探针行常驻视图底部；无读数时按当前页签展示对应提示。 */
  const probeDisplay = $derived(probeText || (view === "grid" ? tr("gridHint") : tr("probeHint")));
  const sourceInfo = $derived.by(() => {
    const c = ctx ?? {};
    const parts = [];
    if (c.connectionId) parts.push(`conn ${String(c.connectionId).slice(0, 8)}`);
    if (c.database) parts.push(c.database);
    if (c.schema) parts.push(c.schema);
    const result = c.result;
    if (result) {
      const count = Array.isArray(result.rows) ? result.rows.length : 0;
      parts.push(`${count} ${tr("rows")}${result.truncated ? tr("truncated") : ""}`);
    }
    return { text: parts.join(" · "), title: typeof c.sql === "string" ? c.sql : "" };
  });

  onMount(() => {
    document.body.classList.add("wb-mode");
    if (context) {
      applyContext(context).catch((error) => {
        console.error("[raster-view] applyContext failed:", error);
        emptyState = { title: tr("fetchFailed"), body: `${error?.message ?? error}`, hint: "" };
      });
    } else {
      emptyState = { title: tr("loading"), body: "", hint: "" };
    }
    const off = onContext((next) => {
      if (next) void applyContext(next).catch((e) => setNotice(`${tr("fetchFailed")}: ${e?.message ?? e}`));
    });
    return () => {
      document.body.classList.remove("wb-mode");
      off();
      clearTimeout(noticeTimer);
    };
  });

  // ------------------------------------------------------------- 上下文应用

  async function applyContext(next) {
    ctx = next ?? {};
    clearNotice();

    const result = ctx.result;
    if (!result || !Array.isArray(result.rows)) {
      emptyState = { title: tr("noRasterTitle"), body: tr("noRasterBody"), hint: tr("emptyHint") };
      return;
    }

    const analysis = analyzeResult(result);
    const { rasterColumns, geometryColumns } = analysis;
    if (rasterColumns.length === 0) {
      const onlyGeometry = geometryColumns.length > 0;
      emptyState = {
        title: onlyGeometry ? tr("geometryOnlyTitle") : tr("noRasterTitle"),
        body: onlyGeometry ? tr("geometryOnlyBody") : tr("noRasterBody"),
        hint: onlyGeometry ? "" : tr("emptyHint"),
      };
      return;
    }

    rasters = buildRasters(result, rasterColumns);
    console.debug("[raster-view] analysis:", {
      kinds: analysis.columns.map((c) => `${c.name}:${c.kind}`),
      datasets: rasters.length,
    });
    if (rasters.length === 0) {
      emptyState = { title: tr("noRasterTitle"), body: tr("noRasterBody"), hint: tr("emptyHint") };
      return;
    }

    emptyState = null;
    await selectDataset(Math.min(Math.max(index, 0), rasters.length - 1));
  }

  async function selectDataset(i) {
    const d = rasters[i];
    if (!d) return;
    index = i;
    dataset = d;
    selectedCell = null;
    // 自定义拉伸属于上一份栅格的值域，切换数据集时复位
    if (render.stretch === "custom") {
      render.stretch = "minmax";
      render.customRange = null;
    }

    // 头部元数据由 buildRasters 嗅探携带：超预算的大栅格不解码，直接提示（元数据仍可展示）。
    const meta = d.meta;
    if (isDecodeOverBudget(meta)) {
      raster = null;
      metaSource = meta;
      setNotice(tr("tooLarge", { w: meta.width, h: meta.height, b: meta.numBands }));
      return;
    }

    try {
      raster = decodeCached(d.hex);
    } catch (error) {
      raster = null;
      metaSource = meta;
      setNotice(`${tr("decodeFailed")}: ${error.message}`);
      return;
    }
    noticeMsg = null;
    render.band = Math.min(render.band, raster.numBands - 1);
    // RGB 通道默认取前三个波段；波段不足时全部指向 band 0（等效灰度）
    render.rgb = {
      r: 0,
      g: raster.numBands >= 2 ? 1 : 0,
      b: raster.numBands >= 3 ? 2 : 0,
    };
    metaSource = raster;
  }

  /** danger 消息常驻内联横幅（可手动关闭）；成功提示走 toast，4 秒后自动消失。 */
  function setNotice(text, danger = true) {
    clearTimeout(noticeTimer);
    noticeMsg = { text, danger };
    if (!danger) {
      noticeTimer = setTimeout(() => {
        noticeMsg = null;
        noticeTimer = null;
      }, 4000);
    }
  }

  /** 关闭当前消息并取消挂起的自动消失计时器（避免误清后续新消息）。 */
  function clearNotice() {
    clearTimeout(noticeTimer);
    noticeTimer = null;
    noticeMsg = null;
  }

  /** 直方图框选区间 → 作为当前波段的渲染拉伸区间。 */
  function applyStretchRange(range) {
    if (!Array.isArray(range) || range.length !== 2) return;
    const [lo, hi] = range;
    if (!(hi > lo)) return;
    render.customRange = [lo, hi];
    render.stretch = "custom";
  }

  // ---------------------------------------------------------------- 探针联动

  /** 影像探针：读数 + 像元值表高亮联动（行列号展示与表头一致，从 1 起）。 */
  function onImageProbe({ col, row, text }) {
    probeText = text;
    gridView?.setHighlight(col, row);
  }

  function onImageProbeLeave() {
    // 鼠标移出影像：回落到选中像元读数；未选中则清空（展示页签提示）。
    probeText = selectedCell && raster
      ? makeProbeText(raster, selectedCell.col, selectedCell.row, probeBands)
      : "";
  }

  /** 影像点击选中：更新读数行（不做像元值表联动）。 */
  function onImageSelect(cell) {
    selectedCell = cell;
    probeText = cell && raster
      ? makeProbeText(raster, cell.col, cell.row, probeBands)
      : "";
  }

  /** 像元值表 hover：仅更新读数行（与表头一致，全波段值）。 */
  function onGridHover({ col, row }) {
    if (raster) probeText = makeProbeText(raster, col, row, probeBands);
  }

  /** 像元值表 click：固定高亮 + 更新读数行。 */
  function onGridClick({ col, row }) {
    gridView?.setHighlight(col, row);
    if (raster) probeText = makeProbeText(raster, col, row, probeBands);
  }

  /** 像元值表 leave：回落到选中像元读数；未选中则清空（展示页签提示）。 */
  function onGridLeave(cell) {
    probeText = cell && raster ? makeProbeText(raster, cell.col, cell.row) : "";
  }

  /** 行列号定位：输入 col/row（1 基），切到像元值表并滚动高亮。 */
  function jump() {
    const r = raster;
    if (!r) return;
    const col = Number.parseInt(jumpCol, 10);
    const row = Number.parseInt(jumpRow, 10);
    if (!Number.isFinite(col) || !Number.isFinite(row)) return;
    // 输入为 1 基（与表头/读数一致），内部转 0 基后夹取
    const clampedCol = Math.max(0, Math.min(r.width - 1, col - 1));
    const clampedRow = Math.max(0, Math.min(r.height - 1, row - 1));
    view = "grid";
    gridView?.scrollToCell(clampedCol, clampedRow);
    gridView?.setHighlight(clampedCol, clampedRow);
    probeText = makeProbeText(r, clampedCol, clampedRow, probeBands);
  }

  // ---------------------------------------------------------------- 导出

  /** 浏览器 canvas 单边安全上限（Safari/iOS 最保守值；超出时 putImageData 会被静默截断）。 */
  const CANVAS_MAX_DIM = 16384;

  /** 当前数据集的导出文件名主体（非法字符替换为下划线）。 */
  function baseName() {
    return exportBaseName(dataset ? datasetName(dataset, metaSource) : "raster");
  }

  /**
   * 按当前渲染模式（单波段色带 / RGB 合成）渲染，经宿主原生保存对话框写入 PNG
   * 与同名 .pngw 世界文件。沙箱 iframe 无 allow-downloads，a[download] 会被静默
   * 丢弃——文件统一走 fileTransfer 桥（beginSave → 分块 write → finish）。
   * 用户在对话框取消属正常流程，静默返回；仅 Web/旧宿主（canSaveFile 已隐藏入口）的防御分支。
   */
  async function savePng() {
    const r = raster;
    if (!r) return;
    try {
      const out = renderCurrentToRGBA(r, renderOptions);
      if (!out) return;
      if (out.width > CANVAS_MAX_DIM || out.height > CANVAS_MAX_DIM) {
        setNotice(tr("savePngTooLarge", { width: out.width, height: out.height, limit: CANVAS_MAX_DIM }));
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = out.width;
      canvas.height = out.height;
      canvas.getContext("2d").putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) {
        setNotice(tr("saveFailed"));
        return;
      }
      const name = baseName();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const result = await saveBytes({ name: `${name}.png`, contentType: "image/png", bytes });
      if (result !== "saved") return; // 用户取消；unsupported 已由菜单显隐兜底
      setNotice(tr("saveDone", { name: `${name}.png` }), false);
      // 同名世界文件（GIS 配准用）：第二个保存对话框；取消或失败不掩盖 PNG 已保存。
      const world = worldFileText(r);
      if (world) {
        await saveBytes({
          name: `${name}.pngw`,
          contentType: "text/plain;charset=utf-8",
          bytes: new TextEncoder().encode(world),
        }).catch(() => {});
      }
    } catch (error) {
      setNotice(`${tr("saveFailed")}: ${error?.message ?? error}`);
    }
  }

  /** 复制元数据、分波段统计与直方图 JSON 到剪贴板。 */
  async function exportJson() {
    const r = raster;
    if (!r) return;
    try {
      const json = buildExportJson(r, {
        invalidSet,
        source: dataset
          ? { name: datasetName(dataset, metaSource), column: dataset.column, row: dataset.rowIndex }
          : null,
      });
      await copyText(JSON.stringify(json, null, 2));
      setNotice(tr("copyJsonDone"), false);
    } catch (error) {
      setNotice(`${tr("copyFailed")}: ${error?.message ?? error}`);
    }
  }

  /**
   * 写剪贴板：优先异步 Clipboard API；沙箱 iframe 未授予 clipboard-write 时
   * 退回 textarea + execCommand，两条路径都失败才抛出。
   */
  async function copyText(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        /* 继续尝试降级方案 */
      }
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:-1000px;left:0;opacity:0;";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) throw new Error("clipboard unavailable");
  }

  /** 复制分波段统计表为 Markdown（目标是文档/报告，比下载文件少一步）。 */
  async function copyMarkdown() {
    const r = raster;
    if (!r) return;
    try {
      await copyText(buildStatsMarkdown(r));
      setNotice(tr("copyDone"), false);
    } catch (error) {
      setNotice(`${tr("copyFailed")}: ${error?.message ?? error}`);
    }
  }

  // ------------------------------------------------------------- 重新取数

  /**
   * 经 host.queryData 原样重跑原查询（不改写投影、不做降采样）。
   * 栅格超出客户端解码预算时在选中阶段提示，由用户自行在 SQL 中处理。
   */
  async function requery() {
    if (!canQueryData()) {
      setNotice(tr("hostTooOld"));
      return;
    }
    const base = stripTrailingSemicolon(ctx?.sql ?? "");
    if (!ctx?.connectionId || !base) {
      setNotice(tr("noConnection"));
      return;
    }

    // 行数不低于原快照行数（重跑时数据集只会多不会少；隐性收缩会静默丢数据集），
    // 下限 200，上限 5000 为宿主硬限（host.mjs queryData 会再钳一次）。
    const priorRows = Array.isArray(ctx?.result?.rows) ? ctx.result.rows.length : 0;
    const rowLimit = Math.min(5000, Math.max(200, priorRows));
    const sql = `SELECT * FROM (${base}) AS pv_src LIMIT ${rowLimit}`;
    refreshing = true;
    try {
      const response = await queryData({
        connectionId: ctx.connectionId,
        database: ctx.database,
        schema: ctx.schema,
        sql,
        maxRows: rowLimit,
      });
      if (Array.isArray(response?.rows) && response.rows.length > 0) {
        await applyContext({
          ...ctx,
          result: {
            columns: (response.columns ?? []).map((c) => (typeof c === "string" ? c : c?.name ?? "col")),
            rows: response.rows,
            truncated: response.truncated,
          },
        });
      } else {
        // 合法地返回空集：保留原结果，中性提示（非失败语义）
        setNotice(tr("requeryEmpty"), false);
      }
    } catch (error) {
      if (error instanceof DataAccessError && error.needsGrant) {
        setNotice(tr("needGrant"));
      } else {
        setNotice(`${tr("fetchFailed")}: ${error?.message ?? error}`);
      }
    } finally {
      refreshing = false;
    }
  }
</script>

<div id="workbench">
  <header class="wb-toolbar">
    <div class="wb-title">{tr("title")}</div>
    <div class="wb-source" title={sourceInfo.title}>{sourceInfo.text}</div>
    <button type="button" class="ghost" disabled={refreshing} onclick={() => void requery()}>
      {tr("refresh")}
    </button>
  </header>

  {#if noticeMsg}
    {#if noticeMsg.danger}
      <div class="wb-notice danger">
        <span class="wb-notice-text">{noticeMsg.text}</span>
        <button type="button" class="wb-notice-close" title={tr("dismissNotice")}
          aria-label={tr("dismissNotice")} onclick={clearNotice}>×</button>
      </div>
    {:else}
      <div class="wb-toast" role="status">{noticeMsg.text}</div>
    {/if}
  {/if}

  {#if emptyState}
    <div class="wb-empty">
      <h2>{emptyState.title}</h2>
      {#if emptyState.body}<p>{emptyState.body}</p>{/if}
      {#if emptyState.hint}<pre use:overlayScrollbar>{emptyState.hint}</pre>{/if}
    </div>
  {:else}
    <div class="wb-layout">
      <aside class="wb-panel">
        <div class="wb-panel-title">{tr("datasets")}</div>
        <DatasetList {rasters} active={index} ramp={render.ramp} onSelect={(i) => void selectDataset(i)} />
      </aside>

      <section class="wb-main wb-panel">
        <ViewToolbar
          bind:view
          canExport={!!raster}
          canSaveFile={!!raster && canFileTransfer()}
          onSavePng={savePng}
          onExportJson={exportJson}
          onCopyMarkdown={copyMarkdown}
        />
        <div class="view-stage">
          <div class="view-pane" hidden={view !== "image"}>
            <ImageView
              {raster}
              options={renderOptions}
              onProbe={onImageProbe}
              onProbeLeave={onImageProbeLeave}
              onPixelSelect={onImageSelect}
            />
          </div>
          <div class="view-pane" hidden={view !== "grid"}>
            <PixelGridView
              bind:this={gridView}
              {raster}
              band={render.band}
              {decimals}
              active={view === "grid"}
              onCellHover={onGridHover}
              onCellClick={onGridClick}
              onGridLeave={onGridLeave}
            />
          </div>
          <div class="probe-bar">
            <div class="jump">
              <label for="jump-row">{tr("jump")}</label>
              <input
                type="number" id="jump-row" min="1" step="1" placeholder="row"
                bind:value={jumpRow}
                onkeydown={(e) => { if (e.key === "Enter") jump(); }}
              />
              <input
                type="number" min="1" step="1" placeholder="col"
                bind:value={jumpCol}
                onkeydown={(e) => { if (e.key === "Enter") jump(); }}
              />
              <button type="button" class="ghost" onclick={jump}>{tr("locate")}</button>
            </div>
            <div class="decimals">
              <label for="decimals-select">{tr("decimals")}</label>
              <select id="decimals-select" bind:value={decimals}>
                {#each [0, 1, 2, 3, 4, 5, 6] as d (d)}
                  <option value={d}>{d}</option>
                {/each}
              </select>
            </div>
            <div class="probe" use:overlayScrollbar>{probeDisplay}</div>
          </div>
        </div>
      </section>

      <aside class="wb-panel wb-side" use:overlayScrollbar>
        <section>
          <div class="wb-panel-title">{tr("metadata")}</div>
          {#if dataset && metaSource}
            <MetaPanel {dataset} source={metaSource} />
          {/if}
        </section>
        <section>
          <div class="wb-panel-title">{tr("render")}</div>
          <RenderControls {raster} options={render} {invalidSet} />
        </section>
        <section>
          <div class="wb-panel-title">{tr("histogram")}</div>
          <Histogram
            {raster}
            band={statsBand}
            invalidValues={render.invalidValues}
            {invalidSet}
            stretch={render.stretch}
            customRange={render.customRange}
            onApplyRange={render.mode === "single" ? applyStretchRange : null}
          />
        </section>
        <section>
          <div class="wb-panel-title">{tr("stats")}</div>
          <BandStats {raster} band={statsBand} />
        </section>
      </aside>
    </div>
  {/if}
</div>
