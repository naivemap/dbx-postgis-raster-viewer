<script>
  /**
   * 单波段直方图（按需计算）。
   *
   * 只统计当前波段：raster 未解码（超预算/失败）或无有效像元时显示空态。
   * 结果按「数据集 + 波段 + 附加无效值」缓存（WeakMap 跟随 raster 生命周期），
   * 切换波段/无效值才重算；抽样上限见 lib/histogram.mjs。
   */
  import { computeHistogram, HISTOGRAM_BINS } from "../lib/histogram.mjs";
  import { stretchRange, fmt } from "../shared.mjs";
  import { tr } from "../i18n.mjs";

  let {
    raster = null,
    band = 0,
    invalidValues = "", // 源字符串：缓存键 / 依赖标识
    invalidSet = null,   // Workbench 层解析好的哨兵值集合（计算用）
    stretch = "minmax",
    customRange = null,
    onApplyRange = null,
  } = $props();

  let canvas = $state(null);
  let size = $state({ w: 0, h: 0 });
  let hist = $state(null);
  /** 悬停柱子：{ index, count, x, y }；null 表示未悬停在绘图区。 */
  let hover = $state(null);
  /** 拖拽选择：{ start, end } 为箱索引（含端点，未排序）；null 表示未选择。 */
  let selection = $state(null);
  /** 最近一次绘制的几何信息（轴宽 / 绘图宽 / 箱数），供命中检测使用。 */
  let layout = null;
  /** 拖拽起点箱索引；非响应式，仅表示手势状态。 */
  let dragStart = null;
  /** 缩放视图（值域）；null 表示显示全量区间。 */
  let view = $state(null);
  /** 当前波段的全量值域，用于缩放钳制。 */
  let fullRange = $state(null);
  /** view 所属的波段 / 无效值标识；切换时重置缩放。 */
  let viewKey = null;

  /** raster → (band|invalidValues → 直方图)；WeakMap 避免手动清理解码结果的缓存。 */
  const cacheByRaster = new WeakMap();
  const MAX_CACHE = 16;

  /**
   * 主题色缓存（--pv-accent 等 CSS 变量字符串）：draw 是悬停/拖拽热路径，
   * 每次重绘 getComputedStyle 会强制样式重算；首次读取后缓存复用。
   * 变量声明含深浅模式覆盖（app.css 的 prefers-color-scheme 块），切换时失效。
   */
  let themeColors = null;
  $effect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const invalidate = () => { themeColors = null; };
    mq.addEventListener?.("change", invalidate);
    return () => mq.removeEventListener?.("change", invalidate);
  });

  // 惰性计算：依赖 band / invalidValues / 缩放视图；区间与拉伸控件同语义（排除哨兵值）。
  $effect(() => {
    const r = raster;
    const bandData = r?.bands?.[band];
    const text = invalidValues;
    if (!bandData) {
      hist = null;
      fullRange = null;
      hover = null;
      selection = null;
      dragStart = null;
      return;
    }

    const key = `${bandData.index}|${text}`;
    if (key !== viewKey) {
      // 换波段 / 无效值后缩放失效
      viewKey = key;
      view = null;
    }
    const zoom = view; // 读取以建立依赖

    let cache = cacheByRaster.get(r);
    if (!cache) {
      cache = new Map();
      cacheByRaster.set(r, cache);
    }
    const invalidS = invalidSet; // 读取 prop 以建立依赖
    const { min, max } = stretchRange(bandData, "minmax", invalidS);
    const full = Number.isFinite(min) && Number.isFinite(max) ? [min, max] : null;
    // 只写不读：effect 内若回读 fullRange 会形成自依赖，触发 effect_update_depth_exceeded
    fullRange = full;

    const range = zoom && full ? zoom : [min, max];
    const cacheKey = `${key}|${range[0]}|${range[1]}`;
    let result = cache.get(cacheKey);
    if (!result) {
      result = computeHistogram(bandData, {
        bins: HISTOGRAM_BINS,
        range,
        invalidSet: invalidS,
        clip: Boolean(zoom),
      });
      if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
      cache.set(cacheKey, result);
    }
    hist = result;
    // 缩放 / 切换波段后旧索引的悬停与选择均失效
    hover = null;
    selection = null;
    dragStart = null;
  });

  /** 区间标注：无有效像元时不展示。 */
  const rangeLabels = $derived(
    hist && hist.valid > 0 ? [fmt(hist.lo), fmt(hist.hi)] : null,
  );

  /** 当前拉伸截点（Min–Max 即全量区间，无需标注）。 */
  const stretchMarks = $derived.by(() => {
    const bandData = raster?.bands?.[band];
    if (!bandData || stretch === "minmax") return null;
    const { min, max } = stretchRange(bandData, stretch, invalidSet, customRange);
    return [min, max];
  });

  /** 选择区间的值域与像元数（抽样时计数为抽样值）。 */
  const selectionInfo = $derived.by(() => {
    if (!selection || !hist || hist.bins <= 0) return null;
    const from = Math.min(selection.start, selection.end);
    const to = Math.max(selection.start, selection.end);
    const step = (hist.hi - hist.lo) / hist.bins;
    const lo = hist.lo + step * from;
    const hi = hist.bins === 1 ? hist.hi : lo + step * (to - from + 1);
    let count = 0;
    for (let i = from; i <= to; i += 1) count += hist.counts[i];
    return { lo, hi, count };
  });

  /** 悬停提示内容：柱子计数与所在区间（抽样时计数为抽样值）。 */
  const hoverInfo = $derived.by(() => {
    if (!hover || !hist || hist.bins <= 0) return null;
    const step = (hist.hi - hist.lo) / hist.bins;
    const lo = hist.lo + step * hover.index;
    const hi = hist.bins === 1 ? hist.hi : lo + step;
    return { count: hover.count, range: `${fmt(lo)} – ${fmt(hi)}` };
  });

  /** 提示框位置：水平钳制在容器内，靠近顶部时翻到光标下方。 */
  const tipStyle = $derived.by(() => {
    if (!hover) return "";
    const half = 56;
    const maxLeft = Math.max(half, (size.w || 0) - half);
    const left = Math.min(Math.max(hover.x, half), maxLeft);
    const flip = hover.y < 36;
    return `left:${left}px;top:${flip ? hover.y + 12 : hover.y - 6}px;`
      + `transform:translate(-50%,${flip ? "0" : "-100%"});`;
  });

  // 画布尺寸跟随容器（右栏宽度变化 / 窄屏折叠）。
  $effect(() => {
    const el = canvas;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      size = { w: el.clientWidth, h: el.clientHeight };
    });
    observer.observe(el);
    size = { w: el.clientWidth, h: el.clientHeight };
    return () => observer.disconnect();
  });

  // 直方图、画布尺寸、悬停柱或选择区间变化时重绘。
  $effect(() => {
    draw(canvas, hist, size, hover?.index ?? -1, selection, hover?.x ?? null, stretchMarks);
  });

  /** 纵轴上界取整到可读刻度（小计数时保证中值刻度为整数）。 */
  function niceCeil(v) {
    if (!(v > 0)) return 1;
    const pow = 10 ** Math.floor(Math.log10(v));
    const n = v / pow;
    const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
    let top = step * pow;
    if (top < 10 && top % 2 !== 0) top += 1;
    return top;
  }

  /** 计数刻度文案（k/M 缩写，避免轴区过宽）。 */
  function fmtCount(v) {
    if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
    if (v >= 1e4) return `${Math.round(v / 1e3)}k`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1).replace(/\.0$/, "")}k`;
    return String(Math.round(v));
  }

  /** 提示框与选择摘要里的精确计数（千分位）。 */
  const fmtInt = (v) => Number(v).toLocaleString();

  /** 选区摘要用的紧凑数值（4 位有效数字，完整精度放在 title 里）。 */
  const fmtShort = (v) => (Number.isFinite(v) ? String(Number(v.toPrecision(4))) : "—");

  /** 指针位置 → 箱索引与画布内坐标；x 越出绘图区返回 null。 */
  function hitTest(event) {
    if (!canvas || !layout || layout.binCount <= 0) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const { left, plotW, binCount } = layout;
    if (x < left || x >= left + plotW) return null;
    let index = Math.floor(((x - left) / plotW) * binCount);
    if (index < 0) index = 0;
    else if (index >= binCount) index = binCount - 1;
    return { index, x, y };
  }

  /** 拖拽时的箱索引：越界钳制到首 / 末箱。 */
  function dragIndex(event) {
    if (!canvas || !layout || layout.binCount <= 0) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const { left, plotW, binCount } = layout;
    let index = Math.floor(((x - left) / plotW) * binCount);
    if (index < 0) index = 0;
    else if (index >= binCount) index = binCount - 1;
    return index;
  }

  function onPointerDown(event) {
    if (event.button !== 0) return;
    const hit = hitTest(event);
    if (!hit) {
      // 点击轴区 / 空白区清除已有选择
      selection = null;
      return;
    }
    dragStart = hit.index;
    selection = { start: hit.index, end: hit.index };
    hover = null;
    canvas.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function onPointerMove(event) {
    if (dragStart !== null) {
      const index = dragIndex(event);
      if (index !== null && (selection?.start !== dragStart || selection?.end !== index)) {
        selection = { start: dragStart, end: index };
      }
      // 拖拽时同步显示当前柱提示，便于实时读数
      const hit = hitTest(event);
      hover = hit && hist
        ? { index: hit.index, count: hist.counts[hit.index], x: hit.x, y: hit.y }
        : null;
      return;
    }
    const hit = hitTest(event);
    if (!hit || !hist || hist.valid === 0) {
      hover = null;
      return;
    }
    hover = { index: hit.index, count: hist.counts[hit.index], x: hit.x, y: hit.y };
  }

  /** 释放指针捕获；pointercancel 等场景下可能并未捕获，直接释放会抛错。 */
  function releaseCapture(event) {
    if (canvas?.hasPointerCapture?.(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
  }

  function onPointerUp(event) {
    if (dragStart === null) return;
    // 未跨箱的单击视为清除选择
    if (!selection || selection.start === selection.end) selection = null;
    dragStart = null;
    releaseCapture(event);
    onPointerMove(event);
  }

  function onPointerCancel(event) {
    dragStart = null;
    hover = null;
    releaseCapture(event);
  }

  function onPointerLeave() {
    if (dragStart === null) hover = null;
  }

  /**
   * 滚轮缩放（rAF 合帧）：以光标所在数值为锚点，缩回全量区间时自动复位。
   * 滚轮是高频事件且每个 view 都派生新的直方图缓存键（必未命中），逐事件
   * 应用会触发一次 200k 抽样重算 + 全画布重绘；合帧后每帧至多一次。
   * 合帧窗口内的连续缩放基于待应用值链式累积，缩放总量与逐事件应用等价。
   */
  let wheelFrame = 0;
  let pendingView; // undefined = 无待应用；null / 数组 = 待应用的 view
  // 组件销毁时取消挂起的合帧回调：后台标签页会暂停 rAF，不清掉会让回调
  // 闭包（pendingView、组件 state 引用）驻留至标签页重新可见。
  $effect(() => () => {
    if (wheelFrame) cancelAnimationFrame(wheelFrame);
    wheelFrame = 0;
  });

  function onWheel(event) {
    if (!canvas || !layout || !hist || !fullRange) return;
    if (!(fullRange[1] > fullRange[0])) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    if (x < layout.left || x >= layout.left + layout.plotW) return;
    event.preventDefault();

    const span = fullRange[1] - fullRange[0];
    const cur = pendingView !== undefined ? pendingView : (view ?? fullRange);
    const ratio = (x - layout.left) / layout.plotW;
    const anchor = cur[0] + ratio * (cur[1] - cur[0]);
    // 行 / 页模式的滚轮（Firefox 等）换算成像素，避免缩放幅度过小
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
    const k = Math.exp(Math.max(-0.5, Math.min(0.5, event.deltaY * unit * 0.0015)));

    let lo = Math.max(fullRange[0], anchor - (anchor - cur[0]) * k);
    let hi = Math.min(fullRange[1], anchor + (cur[1] - anchor) * k);

    // 最小跨度：全量的 1/1000，避免无限放大后出现空图
    const minSpan = span * 0.001;
    if (hi - lo < minSpan) {
      const mid = (lo + hi) / 2;
      lo = Math.max(fullRange[0], mid - minSpan / 2);
      hi = Math.min(fullRange[1], lo + minSpan);
      if (hi - lo < minSpan) lo = Math.max(fullRange[0], hi - minSpan);
    }

    pendingView = lo <= fullRange[0] && hi >= fullRange[1] ? null : [lo, hi];
    if (!wheelFrame) {
      wheelFrame = requestAnimationFrame(() => {
        wheelFrame = 0;
        const next = pendingView;
        pendingView = undefined;
        view = next;
      });
    }
  }

  function resetView() {
    // 清掉合帧窗口内待应用的缩放，避免复位后被旧目标覆盖
    pendingView = undefined;
    view = null;
  }

  function draw(el, data, box, hoverIndex = -1, sel = null, hoverX = null, marks = null) {
    if (!el) return;
    const cssW = Math.max(1, Math.round(box.w || el.clientWidth || 1));
    const cssH = Math.max(1, Math.round(box.h || el.clientHeight || 1));
    const dpr = window.devicePixelRatio || 1;
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (el.width !== pxW || el.height !== pxH) {
      el.width = pxW;
      el.height = pxH;
    }

    const ctx = el.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    if (!data || data.valid === 0 || data.counts.length === 0) {
      layout = null;
      return;
    }

    let max = 0;
    for (let i = 0; i < data.counts.length; i += 1) {
      if (data.counts[i] > max) max = data.counts[i];
    }

    if (!themeColors) {
      const style = getComputedStyle(el);
      themeColors = {
        accent: style.getPropertyValue("--pv-accent").trim() || "#0f6e56",
        grid: style.getPropertyValue("--pv-border").trim() || "rgba(0,0,0,.12)",
        axisLine: style.getPropertyValue("--pv-border-strong").trim() || "rgba(0,0,0,.24)",
        muted: style.getPropertyValue("--pv-muted").trim() || "rgba(0,0,0,.55)",
      };
    }
    const { accent, grid, axisLine, muted } = themeColors;

    // 纵轴：上界取整后按 上界/中值/0 三档标注，柱子按取整上界缩放便于估读。
    const yMax = niceCeil(max);
    const ticks = [yMax, yMax / 2, 0];
    ctx.font = "9px ui-monospace, SFMono-Regular, Consolas, monospace";
    let labelW = 0;
    for (const t of ticks) labelW = Math.max(labelW, ctx.measureText(fmtCount(t)).width);
    // 绘图区四周留白，避免柱子和刻度贴住画布边缘
    const axisW = Math.min(cssW * 0.4, Math.ceil(labelW) + 10);
    const padRight = 6;
    const padLeft = 3; // 纵轴轴线与首箱之间的空隙
    const left = axisW + padLeft;
    const plotW = Math.max(1, cssW - left - padRight);
    const plotTop = 6;
    const plotBottom = Math.max(plotTop + 1, cssH - 3);
    const plotH = plotBottom - plotTop;
    layout = { left, plotW, binCount: data.counts.length };

    // 网格线 + 刻度值（先画，柱子在之上）。顶部参考线省略，避免贴边显突兀。
    ctx.textAlign = "right";
    ctx.lineWidth = 1;
    for (const t of ticks) {
      const ratio = yMax > 0 ? t / yMax : 0;
      const y = plotBottom - ratio * plotH;
      if (ratio < 1) {
        ctx.strokeStyle = grid;
        // 中值参考线用虚线，降低视觉噪音
        ctx.setLineDash(ratio > 0 ? [2, 3] : []);
        ctx.beginPath();
        ctx.moveTo(axisW, Math.round(y) + 0.5);
        ctx.lineTo(left + plotW, Math.round(y) + 0.5);
        ctx.stroke();
      }
      ctx.fillStyle = muted;
      ctx.textBaseline = ratio >= 1 ? "top" : ratio <= 0 ? "bottom" : "middle";
      ctx.fillText(fmtCount(t), axisW - 4, ratio >= 1 ? plotTop : ratio <= 0 ? plotBottom : y);
    }
    ctx.setLineDash([]);

    const binW = plotW / data.counts.length;
    // 固定柱宽 + 小数坐标：逐边取整会让柱子宽度在 2/3px 间交替，显得粗细不一
    const gap = binW >= 2.5 ? 1 : 0;
    const barW = Math.max(1, binW - gap);
    ctx.fillStyle = accent;

    let hoverRect = null;
    for (let i = 0; i < data.counts.length; i += 1) {
      const count = data.counts[i];
      if (count === 0) continue;
      const h = Math.max(1, (count / yMax) * plotH);
      const x = left + i * binW + gap / 2;
      ctx.fillRect(x, plotBottom - h, barW, h);
      if (i === hoverIndex) hoverRect = { x, y: plotBottom - h, w: barW, h };
    }

    // 悬停：光标处 1px 竖直准线 + 当前柱描边
    if (hoverX !== null && hoverX >= left && hoverX <= left + plotW) {
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(Math.round(hoverX) + 0.5, plotTop);
      ctx.lineTo(Math.round(hoverX) + 0.5, plotBottom);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (hoverRect) {
      const hx = Math.round(hoverRect.x);
      const hw = Math.max(1, Math.round(hoverRect.w));
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      ctx.strokeRect(
        hx + 0.5,
        Math.round(hoverRect.y) + 0.5,
        Math.max(1, hw - 1),
        Math.max(1, hoverRect.h - 1),
      );
    }

    // 选择区间：弱填充 + 两侧柔和边界线，不使用顶部实心带
    if (sel) {
      const from = Math.min(sel.start, sel.end);
      const to = Math.max(sel.start, sel.end);
      const x0 = Math.round(left + from * binW);
      const x1 = Math.round(left + (to + 1) * binW);
      const w = Math.max(1, x1 - x0);
      ctx.save();
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.1;
      ctx.fillRect(x0, plotTop, w, plotBottom - plotTop);
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + 0.5, plotTop);
      ctx.lineTo(x0 + 0.5, plotBottom);
      ctx.moveTo(x1 - 0.5, plotTop);
      ctx.lineTo(x1 - 0.5, plotBottom);
      ctx.stroke();
      ctx.restore();
    }

    // 拉伸截点：P2/P98 或自定义区间的竖直虚线，提示色带截断位置
    if (marks) {
      const span = data.hi - data.lo;
      if (span > 0) {
        ctx.save();
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.5;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        for (const v of marks) {
          const t = (v - data.lo) / span;
          if (!(t >= 0 && t <= 1)) continue;
          // 贴边（如 P2 恰为最小值）时向内收 1px，避免与纵轴/边框重合而看不见
          const px = Math.min(plotW - 1, Math.max(1, t * plotW));
          const mx = Math.round(left + px) + 0.5;
          ctx.beginPath();
          ctx.moveTo(mx, plotTop);
          ctx.lineTo(mx, plotBottom);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 纵轴轴线：最后绘制，避免被首箱柱子遮住
    ctx.strokeStyle = axisLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(axisW) + 0.5, plotTop);
    ctx.lineTo(Math.round(axisW) + 0.5, plotBottom);
    ctx.stroke();
  }
</script>

<div class="histogram">
  {#if hist && hist.valid > 0}
    <div class="hist-graphic" role="img" aria-label={tr("histogram")}>
      <canvas
        class="hist-canvas"
        bind:this={canvas}
        aria-hidden="true"
        onpointerdown={onPointerDown}
        onpointermove={onPointerMove}
        onpointerup={onPointerUp}
        onpointercancel={onPointerCancel}
        onpointerleave={onPointerLeave}
        onwheel={onWheel}
        ondblclick={resetView}
      ></canvas>
      {#if hoverInfo}
        <div class="hist-tip" style={tipStyle} aria-hidden="true">
          <span><b>{fmtInt(hoverInfo.count)}</b> {tr("histogramPixels")}</span>
          <span class="hist-tip-range">{hoverInfo.range}</span>
        </div>
      {/if}
    </div>
    {#if selectionInfo}
      <div class="hist-selection">
        <span
          class="hist-selection-range"
          title={`${fmt(selectionInfo.lo)} – ${fmt(selectionInfo.hi)}`}
        >{tr("histogramSelected")} {fmtShort(selectionInfo.lo)} – {fmtShort(selectionInfo.hi)}</span>
        <span class="hist-selection-end">
          <span>{fmtInt(selectionInfo.count)} {tr("histogramPixels")}</span>
          {#if onApplyRange && selectionInfo.hi > selectionInfo.lo}
            <button
              type="button"
              class="hist-apply"
              title={tr("histogramApplyStretch")}
              onclick={() => onApplyRange([selectionInfo.lo, selectionInfo.hi])}
            >{tr("histogramApplyStretchShort")}</button>
          {/if}
        </span>
      </div>
    {:else}
      <!-- 无选区时用提示与总数占位：既保持高度稳定，也不留大片空白 -->
      <div class="hist-selection hist-selection-idle">
        <span class="hist-selection-range">{tr("histogramDragHint")}</span>
        <span class="hist-selection-end">
          <span>{fmtInt(hist.valid)} {tr("histogramPixels")}</span>
        </span>
      </div>
    {/if}
    <div class="hist-range">
      <span>{rangeLabels?.[0] ?? ""}</span>
      <span class="hist-meta">
        {#if view}
          <button type="button" class="hist-reset" onclick={resetView}>{tr("histogramResetZoom")}</button>
        {/if}
      </span>
      <span>{rangeLabels?.[1] ?? ""}</span>
    </div>
  {:else}
    <div class="hist-empty">{tr("histogramEmpty")}</div>
  {/if}
</div>
