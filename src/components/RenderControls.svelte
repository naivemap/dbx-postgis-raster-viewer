<script>
  /**
   * 渲染调整：渲染模式 / 波段（单波段）/ RGB 通道（合成）/ 色带（仅单波段）/
   * 拉伸 / 无效值。band/ramp/stretch/invalidValues/mode/rgbR/rgbG/rgbB 为双向绑定。
   * nodata 值只读展示（与解码层掩膜语义一致）：单波段显示当前波段，RGB 模式
   * 逐通道一行合并展示（任一通道掩膜都会让像元透明）；RGB 另在每个通道选择器
   * 下方标注该通道的拉伸区间（左 min、右 max，与单波段色带一致）。
   * 业务哨兵值（无效值）输入后与 nodata 一样渲染为透明。
   */
  import { onMount } from "svelte";
  import { RAMPS, rampGradient } from "../lib/raster-render.mjs";
  import { tr } from "../i18n.mjs";
  import { fmt, stretchRange, rampCssGradient } from "../shared.mjs";

  let {
    raster = null,
    mode = $bindable("single"),
    band = $bindable(0),
    rgbR = $bindable(0),
    rgbG = $bindable(1),
    rgbB = $bindable(2),
    ramp = $bindable("gray"),
    stretch = $bindable("minmax"),
    invalidValues = $bindable(""), // 输入框源字符串
    invalidSet = null,             // Workbench 层解析好的哨兵值集合（计算用）
    customRange = null,
  } = $props();

  const isRgb = $derived(mode === "rgb");

  /** 切换渲染模式：自定义拉伸区间只属于单波段，切到 RGB 时回落到 Min–Max。 */
  function onModeChange(event) {
    mode = event.target.value;
    if (mode === "rgb" && stretch === "custom") stretch = "minmax";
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

  /** 哨兵值输入草稿：300ms 防抖后上抛父级，避免逐击键触发全图重渲染。 */
  let invalidDraft = $state(invalidValues);
  let invalidTimer = null;

  function onInvalidInput(event) {
    invalidDraft = event.target.value;
    clearTimeout(invalidTimer);
    invalidTimer = setTimeout(() => {
      invalidValues = invalidDraft;
    }, 300);
  }

  onMount(() => () => clearTimeout(invalidTimer));

  /** 当前波段的 nodata：掩膜生效时显示值，否则显示未设置（与 decodeRasterWkb 语义一致）。 */
  const nodataText = $derived.by(() => {
    const bandData = raster?.bands?.[band];
    if (!bandData) return "—";
    const active = !Number.isNaN(bandData.nodata) && (bandData.hasNodata || bandData.nodata !== 0);
    return active ? fmt(bandData.nodata) : tr("nodataNotSet");
  });

  /** 当前波段在当前拉伸下的区间标注（色带预览条下方），哨兵值一并排除。 */
  const rangeLabels = $derived.by(() => {
    const bandData = raster?.bands?.[band];
    if (!bandData) return null;
    const { min, max } = stretchRange(bandData, stretch, invalidSet, customRange);
    return [fmt(min), fmt(max)];
  });

  /**
   * 多通道 nodata 分组成行：相邻通道文本相同时合并通道标签（R=G=B 灰度绑定只
   * 留一行 "RGB …"），避免重复绑定时把同一值展示三次。返回每行一条字符串，
   * 由模板逐行渲染 —— 多波段数值并排一行容易撑破侧栏。
   */
  function mergeChannelGroups(parts) {
    const groups = [];
    for (const part of parts) {
      const last = groups[groups.length - 1];
      if (last && last.text === part.text) last.label += part.label;
      else groups.push({ ...part });
    }
    return groups.map((group) => `${group.label} ${group.text}`);
  }

  const rgbChannelParts = (project) => [rgbR, rgbG, rgbB].map((i, c) => {
    const b = raster?.bands?.[i];
    return b ? { label: "RGB"[c], text: project(b) } : null;
  }).filter(Boolean);

  /** 无效值行：单波段一行，RGB 每通道一行（任一通道掩膜都会让像元透明）。 */
  const nodataLines = $derived.by(() => {
    if (!isRgb) return [nodataText];
    return mergeChannelGroups(rgbChannelParts((b) => {
      const active = !Number.isNaN(b.nodata) && (b.hasNodata || b.nodata !== 0);
      return active ? fmt(b.nodata) : tr("nodataNotSet");
    }));
  });

  /** 单通道拉伸区间（与渲染用的区间一致；custom 仅单波段，故不传 customRange）。 */
  function channelRange(index) {
    const b = raster?.bands?.[index];
    return b ? stretchRange(b, stretch, invalidSet, null) : null;
  }

  const rangeR = $derived(channelRange(rgbR));
  const rangeG = $derived(channelRange(rgbG));
  const rangeB = $derived(channelRange(rgbB));

  $effect(() => {
    if (!preview) return;
    preview.width = 256;
    preview.height = 1;
    preview.getContext("2d").putImageData(new ImageData(rampGradient(ramp, 256), 256, 1), 0, 0);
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
    <select value={mode} onchange={onModeChange}>
      <option value="single">{tr("modeSingle")}</option>
      <option value="rgb">{tr("modeRgb")}</option>
    </select>
  </label>
  {#if isRgb}
    <!-- RGB 合成：三通道各选一个波段（允许重复绑定，同一波段即灰度）；
         每个选择器下方跟一条拉伸区间标注，左 min、右 max，与单波段色带一致 -->
    <label>
      <span>{tr("channelR")}</span>
      <select value={String(rgbR)} onchange={(e) => (rgbR = Number(e.target.value) || 0)}>
        {#each raster?.bands ?? [] as b}
          <option value={String(b.index)}>Band {b.index + 1} · {b.pixelType}</option>
        {/each}
      </select>
    </label>
    {@render channelRangeLine(rangeR)}
    <label>
      <span>{tr("channelG")}</span>
      <select value={String(rgbG)} onchange={(e) => (rgbG = Number(e.target.value) || 0)}>
        {#each raster?.bands ?? [] as b}
          <option value={String(b.index)}>Band {b.index + 1} · {b.pixelType}</option>
        {/each}
      </select>
    </label>
    {@render channelRangeLine(rangeG)}
    <label>
      <span>{tr("channelB")}</span>
      <select value={String(rgbB)} onchange={(e) => (rgbB = Number(e.target.value) || 0)}>
        {#each raster?.bands ?? [] as b}
          <option value={String(b.index)}>Band {b.index + 1} · {b.pixelType}</option>
        {/each}
      </select>
    </label>
    {@render channelRangeLine(rangeB)}
  {:else}
    <label>
      <span>{tr("band")}</span>
      <select
        value={String(band)}
        onchange={(e) => (band = Number(e.target.value) || 0)}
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
            class:selected={ramp === key}
            title={label}
            aria-label={`${tr("ramp")}: ${label}`}
            style:background={rampCssGradient(key)}
            onclick={() => (ramp = key)}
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
  {/if}

  <label>
    <span>{tr("stretch")}</span>
    <select value={stretch} onchange={(e) => (stretch = e.target.value)}>
      <option value="minmax">{tr("stretchMinMax")}</option>
      <option value="p2p98">{tr("stretchPercent")}</option>
      {#if customRange && !isRgb}
        <option value="custom">{tr("stretchCustom")}</option>
      {/if}
    </select>
  </label>

  <div class="readonly-row">
    <span>{tr("bandNodata")}</span>
    <span
      class="readonly-value"
      class:stacked={nodataLines.length > 1}
      title={nodataLines.length > 1 ? nodataLines.join(" · ") : undefined}
    >
      {#each nodataLines as line}<span class="line">{line}</span>{/each}
    </span>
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
