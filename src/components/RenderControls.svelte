<script>
  /**
   * 渲染调整：渲染模式 + 各模式专属控件 + 拉伸 / 无效值。
   *
   * 状态由 Workbench 的单个渲染选项对象承载（options，原地改写），与 shared.mjs
   * 的 RENDER_MODES 描述符一一对应。新增模式（如地形晕渲）的接入点只有两处：
   * 1) MODE_OPTIONS 追加下拉项；2) 模板追加 `{:else if}` 分支放该模式专属控件。
   *
   * nodata 值只读展示（与解码层掩膜语义一致）：单波段显示当前波段，RGB 模式
   * 三通道合并为一行（任一通道掩膜都会让像元透明），超出时截断、悬停 title 看全；
   * RGB 另在每个通道选择器下方标注该通道的拉伸区间（左 min、右 max，与单波段色带一致）。
   * 业务哨兵值（无效值）输入后与 nodata 一样渲染为透明。
   */
  import { onMount, untrack } from "svelte";
  import { RAMPS, rampGradient } from "../lib/raster-render.mjs";
  import { tr } from "../i18n.mjs";
  import { fmt, stretchRange, rampCssGradient } from "../shared.mjs";

  let {
    raster = null,
    /** 渲染选项（原地改写）：mode / band / rgb / ramp / stretch / customRange / invalidValues */
    options = {},
    invalidSet = null,  // Workbench 层解析好的哨兵值集合（计算用）
  } = $props();

  /** 渲染模式下拉项：新增模式在此追加一项，并在模板中补一段该模式的控件分支。 */
  const MODE_OPTIONS = [
    { value: "single", label: "modeSingle" },
    { value: "rgb", label: "modeRgb" },
  ];

  const isSingle = $derived(options.mode === "single");
  const isRgb = $derived(options.mode === "rgb");

  /** 切换渲染模式：自定义拉伸区间只属于单波段，切到其它模式时回落到 Min–Max。 */
  function onModeChange(event) {
    options.mode = event.target.value;
    if (options.mode !== "single" && options.stretch === "custom") options.stretch = "minmax";
  }

  /** 色带色块行：预设键 → i18n 标签键。 */
  const RAMP_LABELS = {
    gray: "rampGray",
    viridis: "rampViridis",
    turbo: "rampTurbo",
    bluewhitered: "rampBlueWhiteRed",
    terrain: "rampTerrain",
  };

  let preview = $state(null);

  /** 哨兵值输入草稿：300ms 防抖后写回父级状态，避免逐击键触发全图重渲染。
   *  仅取初值（此后输入框独占草稿），故用 untrack 显式声明不追踪该读取。 */
  let invalidDraft = $state(untrack(() => options.invalidValues));
  let invalidTimer = null;

  function onInvalidInput(event) {
    invalidDraft = event.target.value;
    clearTimeout(invalidTimer);
    invalidTimer = setTimeout(() => {
      options.invalidValues = invalidDraft;
    }, 300);
  }

  onMount(() => () => clearTimeout(invalidTimer));

  /** 当前波段的 nodata：掩膜生效时显示值，否则显示未设置（与 decodeRasterWkb 语义一致）。 */
  const nodataText = $derived.by(() => {
    const bandData = raster?.bands?.[options.band];
    if (!bandData) return "—";
    const active = !Number.isNaN(bandData.nodata) && (bandData.hasNodata || bandData.nodata !== 0);
    return active ? fmt(bandData.nodata) : tr("nodataNotSet");
  });

  /** 当前波段在当前拉伸下的区间标注（色带预览条下方），哨兵值一并排除。 */
  const rangeLabels = $derived.by(() => {
    const bandData = raster?.bands?.[options.band];
    if (!bandData) return null;
    const { min, max } = stretchRange(bandData, options.stretch, invalidSet, options.customRange);
    return [fmt(min), fmt(max)];
  });

  /**
   * 多通道 nodata 合并为一行：相邻通道文本相同时合并通道标签（R=G=B 灰度绑定
   * 只留 "RGB …"），避免重复绑定时把同一值展示三次。整行超出时由 CSS 截断，
   * 悬停经 title 查看完整内容。
   */
  function mergeChannelLabels(parts) {
    const groups = [];
    for (const part of parts) {
      const last = groups[groups.length - 1];
      if (last && last.text === part.text) last.label += part.label;
      else groups.push({ ...part });
    }
    return groups.map((group) => `${group.label} ${group.text}`).join(" · ");
  }

  const rgbChannelParts = (project) => [options.rgb.r, options.rgb.g, options.rgb.b].map((i, c) => {
    const b = raster?.bands?.[i];
    return b ? { label: "RGB"[c], text: project(b) } : null;
  }).filter(Boolean);

  /** 无效值行：单波段显示当前波段，RGB 三通道合并为一行（任一通道掩膜都会让像元透明）。 */
  const nodataDisplay = $derived.by(() => {
    if (!isRgb) return nodataText;
    const parts = rgbChannelParts((b) => {
      const active = !Number.isNaN(b.nodata) && (b.hasNodata || b.nodata !== 0);
      return active ? fmt(b.nodata) : tr("nodataNotSet");
    });
    return parts.length > 0 ? mergeChannelLabels(parts) : "";
  });

  /** 单通道拉伸区间（与渲染用的区间一致；custom 仅单波段，故不传 customRange）。 */
  function channelRange(index) {
    const b = raster?.bands?.[index];
    return b ? stretchRange(b, options.stretch, invalidSet, null) : null;
  }

  const rangeR = $derived(channelRange(options.rgb.r));
  const rangeG = $derived(channelRange(options.rgb.g));
  const rangeB = $derived(channelRange(options.rgb.b));

  $effect(() => {
    if (!preview) return;
    preview.width = 256;
    preview.height = 1;
    preview.getContext("2d").putImageData(new ImageData(rampGradient(options.ramp, 256), 256, 1), 0, 0);
  });
</script>

{#snippet channelRangeLine(range)}
  {#if range}
    <div class="ramp-range channel-range">
      <span>{fmt(range.min)}</span>
      <span>{fmt(range.max)}</span>
    </div>
  {/if}
{/snippet}

<div class="render-controls">
  <label>
    <span>{tr("renderMode")}</span>
    <select value={options.mode} onchange={onModeChange}>
      {#each MODE_OPTIONS as m}
        <option value={m.value}>{tr(m.label)}</option>
      {/each}
    </select>
  </label>

  {#if isSingle}
    <!-- 单波段：波段 + 色带 + 色带预览（下方标注当前拉伸区间） -->
    <label>
      <span>{tr("band")}</span>
      <select
        value={String(options.band)}
        onchange={(e) => (options.band = Number(e.target.value) || 0)}
      >
        {#each raster?.bands ?? [] as b}
          <option value={String(b.index)}>Band {b.index + 1} · {b.pixelType}</option>
        {/each}
      </select>
    </label>
    <div class="ramp-row">
      <span>{tr("ramp")}</span>
      <div class="ramp-swatches">
        {#each Object.keys(RAMPS) as key}
          {@const label = tr(RAMP_LABELS[key] ?? key)}
          <button
            type="button"
            class="swatch"
            class:selected={options.ramp === key}
            title={label}
            aria-label={`${tr("ramp")}: ${label}`}
            style:background={rampCssGradient(key)}
            onclick={() => (options.ramp = key)}
          ></button>
        {/each}
      </div>
    </div>
    <div class="ramp-preview-wrap">
      <canvas id="ramp-preview" bind:this={preview}></canvas>
      <div class="ramp-range">
        <span>{rangeLabels?.[0] ?? ""}</span>
        <span>{rangeLabels?.[1] ?? ""}</span>
      </div>
    </div>
  {:else if isRgb}
    <!-- RGB 合成：三通道各选一个波段（允许重复绑定，同一波段即灰度）；
         每个选择器下方跟一条拉伸区间标注，左 min、右 max，与单波段色带一致 -->
    <label>
      <span>{tr("channelR")}</span>
      <select value={String(options.rgb.r)} onchange={(e) => (options.rgb.r = Number(e.target.value) || 0)}>
        {#each raster?.bands ?? [] as b}
          <option value={String(b.index)}>Band {b.index + 1} · {b.pixelType}</option>
        {/each}
      </select>
    </label>
    {@render channelRangeLine(rangeR)}
    <label>
      <span>{tr("channelG")}</span>
      <select value={String(options.rgb.g)} onchange={(e) => (options.rgb.g = Number(e.target.value) || 0)}>
        {#each raster?.bands ?? [] as b}
          <option value={String(b.index)}>Band {b.index + 1} · {b.pixelType}</option>
        {/each}
      </select>
    </label>
    {@render channelRangeLine(rangeG)}
    <label>
      <span>{tr("channelB")}</span>
      <select value={String(options.rgb.b)} onchange={(e) => (options.rgb.b = Number(e.target.value) || 0)}>
        {#each raster?.bands ?? [] as b}
          <option value={String(b.index)}>Band {b.index + 1} · {b.pixelType}</option>
        {/each}
      </select>
    </label>
    {@render channelRangeLine(rangeB)}
  {/if}

  <label>
    <span>{tr("stretch")}</span>
    <select value={options.stretch} onchange={(e) => (options.stretch = e.target.value)}>
      <option value="minmax">{tr("stretchMinMax")}</option>
      <option value="p2p98">{tr("stretchPercent")}</option>
      {#if options.customRange && isSingle}
        <option value="custom">{tr("stretchCustom")}</option>
      {/if}
    </select>
  </label>

  <div class="readonly-row">
    <span>{tr("bandNodata")}</span>
    <span class="readonly-value" title={isRgb ? nodataDisplay : undefined}>{nodataDisplay}</span>
  </div>

  <label>
    <span>{tr("invalidValues")}</span>
    <input
      type="text"
      value={invalidDraft}
      oninput={onInvalidInput}
      title={tr("invalidValuesHint")}
    />
  </label>
</div>
