<script>
  /**
   * 影像视图：画布按栅格长宽比等比缩放铺满预览区（小图放大、大图缩小均适配）。
   * 渲染模式 "single" 走单波段色带，"rgb" 走三通道合成（各通道独立拉伸）。
   * 探针（mousemove）读取像元值经 onProbe 上抛，mouseleave 经 onProbeLeave 复位。
   * 点击选中像元：DOM overlay 高亮标记（不触发重渲染），再点同一像元取消；
   * 选中经 onPixelSelect 上抛（null = 取消选中），波段/色带/拉伸变化保留选中。
   * 业务哨兵值（invalidSet，Workbench 层解析好的集合）与 nodata 一样渲染为透明。
   */
  import { onMount } from "svelte";
  import { makeProbeText, renderBandIndices, renderCurrentToRGBA } from "../shared.mjs";
  import { overlayScrollbar } from "../lib/overlay-scrollbar.mjs";

  let {
    raster = null,
    mode = "single",   // "single" | "rgb"
    rgb = { r: 0, g: 1, b: 2 }, // RGB 模式三通道波段索引（已由 Workbench clamp）
    band = 0,
    ramp = "gray",
    stretch = "minmax",
    customRange = null,
    invalidSet = null,  // Workbench 层解析一次的业务哨兵值集合
    onProbe,
    onProbeLeave,
    onPixelSelect,
  } = $props();

  let canvas = $state(null);
  let wrap = $state(null);
  let selected = $state(null); // 选中的像元 {col, row}（0 基）；null = 未选中

  $effect(() => {
    renderImage();
  });

  // 切换数据集（raster 引用变化）时清除选中；渲染参数变化不产生依赖、不影响选中。
  $effect(() => {
    void raster;
    selected = null;
  });

  /** 选中标记的覆盖框样式（百分比定位，随画布缩放自适应）。 */
  const markerStyle = $derived.by(() => {
    if (!selected || !raster) return "";
    const x = (selected.col / raster.width) * 100;
    const y = (selected.row / raster.height) * 100;
    const w = 100 / raster.width;
    const h = 100 / raster.height;
    return `left:${x}%;top:${y}%;width:${w}%;height:${h}%`;
  });

  onMount(() => {
    const observer = new ResizeObserver(() => requestAnimationFrame(() => fitRasterCanvas()));
    observer.observe(wrap);
    return () => observer.disconnect();
  });

  /** 当前渲染设置下要展示的波段索引（RGB 模式为三通道去重）；随渲染参数派生，
   *  探针 mousemove 高频读取不再逐次重算（含 new Set 分配）。 */
  const probeBands = $derived(raster ? renderBandIndices(raster, {
    band,
    channels: mode === "rgb" ? [rgb.r, rgb.g, rgb.b] : null,
  }) : null);

  /** 按当前渲染模式产出 RGBA：单波段走色带，RGB 走三通道独立拉伸后合成。 */
  function renderCurrent(r) {
    return renderCurrentToRGBA(r, { mode, band, rgb, ramp, stretch, invalidSet, customRange });
  }

  function renderImage() {
    const r = raster;
    if (!r) {
      if (canvas) {
        canvas.width = 1;
        canvas.height = 1;
        canvas.style.width = "";
        canvas.style.height = "";
      }
      return;
    }
    if (!canvas) return;
    const out = renderCurrent(r);
    if (!out) return;
    canvas.width = out.width;
    canvas.height = out.height;
    canvas.getContext("2d").putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
    fitRasterCanvas();
  }

  /** wrap 内边距缓存：由静态 CSS 决定（当前为 0），避免每次重渲染/resize 都 getComputedStyle。 */
  let wrapPadding = null;

  /** 画布按栅格长宽比等比缩放铺满预览区。 */
  function fitRasterCanvas() {
    if (!raster || !canvas || !canvas.width || !canvas.height || !wrap) return;
    if (!wrapPadding) {
      const style = getComputedStyle(wrap);
      wrapPadding = {
        left: parseFloat(style.paddingLeft) || 0,
        right: parseFloat(style.paddingRight) || 0,
        top: parseFloat(style.paddingTop) || 0,
        bottom: parseFloat(style.paddingBottom) || 0,
      };
    }
    const availW = wrap.clientWidth - wrapPadding.left - wrapPadding.right;
    const availH = wrap.clientHeight - wrapPadding.top - wrapPadding.bottom;
    if (availW <= 0 || availH <= 0) return;
    const scale = Math.min(availW / canvas.width, availH / canvas.height);
    const w = `${Math.max(1, Math.round(canvas.width * scale))}px`;
    const h = `${Math.max(1, Math.round(canvas.height * scale))}px`;
    if (canvas.style.width === w && canvas.style.height === h) return;
    canvas.style.width = w;
    canvas.style.height = h;
  }

  /** 事件坐标 → 栅格像元（0 基）；越界或无法换算时返回 null。 */
  function pixelFromEvent(event) {
    const r = raster;
    if (!r || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const col = Math.floor(((event.clientX - rect.left) / rect.width) * r.width);
    const row = Math.floor(((event.clientY - rect.top) / rect.height) * r.height);
    if (col < 0 || row < 0 || col >= r.width || row >= r.height) return null;
    return { col, row };
  }

  function onMouseMove(event) {
    const px = pixelFromEvent(event);
    if (!px) return;
    onProbe?.({ col: px.col, row: px.row, text: makeProbeText(raster, px.col, px.row, probeBands) });
  }

  /** 点击选中：点像素选中，再点同一像元取消，点其他像元切换。 */
  function onClick(event) {
    const px = pixelFromEvent(event);
    if (!px) return;
    if (selected && selected.col === px.col && selected.row === px.row) {
      selected = null;
      onPixelSelect?.(null);
    } else {
      selected = px;
      onPixelSelect?.(px);
    }
  }
</script>

<div class="canvas-wrap" bind:this={wrap} use:overlayScrollbar>
  <div class="canvas-frame">
    <canvas
      id="raster-canvas"
      bind:this={canvas}
      onmousemove={onMouseMove}
      onmouseleave={() => onProbeLeave?.()}
      onclick={onClick}
    ></canvas>
    {#if selected && raster}
      <div class="pixel-marker" style={markerStyle}></div>
    {/if}
  </div>
</div>
