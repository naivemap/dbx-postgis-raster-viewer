<script>
  /**
   * 元数据面板。source 为解码输出或头部嗅探结果（字段同构，超预算大栅格仍可展示元数据）；
   * 默认只展示核心字段，地理参考细节与行内其他字段（≤8 个）折叠在「更多信息」中按需展开。
   */
  import { tr } from "../i18n.mjs";
  import { formatBytes } from "../lib/analyze.mjs";

  let { dataset, source } = $props();

  let expanded = $state(false); // 折叠区是否展开

  /** 格式化浮点数：有效数字 + 去浮点噪声/尾零 */
  const fmt = (v, sig = 4) => (v == null || Number.isNaN(v) ? "—" : Number(v.toPrecision(sig)).toString());

  const core = $derived.by(() => {
    const r = source;
    if (!r) return [];
    return [
      [tr("sourceCell"), `row ${dataset.rowIndex + 1} · ${dataset.column}`],
      [tr("size"), `${r.width} × ${r.height}`],
      [tr("bandsCount"), String(r.numBands)],
      [tr("srid"), r.srid === 0 ? tr("sridUnknown") : String(r.srid)],
      [tr("scale"), `${fmt(r.scaleX)}, ${fmt(r.scaleY)}`],
      [tr("bytes"), formatBytes(r.byteLength)],
    ];
  });

  const extra = $derived.by(() => {
    const r = source;
    if (!r) return [];
    const list = [
      [tr("origin"), `${fmt(r.ipX, 7)}, ${fmt(r.ipY, 7)}`],
      [tr("extent"), r.extent ? r.extent.map((v) => fmt(v, 7)).join(", ") : "—"],
      [tr("skew"), `${fmt(r.skewX)}, ${fmt(r.skewY)}`],
      [tr("endian"), r.littleEndian ? tr("endianLe") : tr("endianBe")],
    ];
    const attrKeys = Object.keys(dataset.attributes).filter((k) => k !== dataset.column).slice(0, 8);
    for (const key of attrKeys) list.push([key, String(dataset.attributes[key])]);
    return list;
  });
</script>

<div class="meta-grid">
  {#each core as [k, v]}
    <div><span class="k">{k}</span><span class="v">{v}</span></div>
  {/each}
</div>

{#if extra.length}
  <!-- 开关与折叠区同包一层：两者之间不留 gap，收起时不留尾部空白 -->
  <div class="meta-more">
    <button
      type="button"
      class="meta-toggle"
      aria-expanded={expanded}
      aria-controls="meta-extra"
      onclick={() => (expanded = !expanded)}
    >
      <span class="ln" aria-hidden="true"></span>
      <span class="label">{expanded ? tr("metaLess") : tr("metaMore")}</span>
      {#if !expanded}
        <span class="meta-count">{extra.length}</span>
      {/if}
      <svg class="meta-caret" class:is-open={expanded} width="9" height="6" viewBox="0 0 9 6" aria-hidden="true">
        <path
          d="M1.5 1.5 L4.5 4.5 L7.5 1.5"
          fill="none" stroke="currentColor" stroke-width="1.4"
          stroke-linecap="round" stroke-linejoin="round"
        />
      </svg>
      <span class="ln" aria-hidden="true"></span>
    </button>
    <div class="meta-collapse" class:is-open={expanded} id="meta-extra" aria-hidden={!expanded}>
      <div class="meta-collapse-inner">
        <div class="meta-grid">
          {#each extra as [k, v]}
            <div><span class="k">{k}</span><span class="v">{v}</span></div>
          {/each}
        </div>
      </div>
    </div>
  </div>
{/if}
