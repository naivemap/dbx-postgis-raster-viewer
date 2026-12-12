/**
 * 工作台 / 输入页共享的纯函数（无 DOM、无响应式，供 Svelte 组件与单测复用）。
 */
import { bandPercentile, pixelToWorld } from "./lib/wkb-raster.mjs";
import { RAMPS, renderBandToRGBA, renderCompositeToRGBA } from "./lib/raster-render.mjs";
import { tr } from "./i18n.mjs";

/** 紧凑数值格式：6 位有效数字，非有限值显示为 —。 */
export const fmt = (v) => (Number.isFinite(v) ? String(Number(v.toPrecision(6))) : "—");

/**
 * 解析业务哨兵值输入（逗号分隔的数字串，兼容中文逗号与空白）。
 * @returns {Set<number>|null} 至少一个合法数字时返回集合，否则 null
 */
export function parseInvalidValues(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const values = text
    .split(/[,，]/)
    .map((s) => Number(s.trim()))
    .filter(Number.isFinite);
  return values.length > 0 ? new Set(values) : null;
}

/**
 * 拉伸区间：custom 用框选区间，p2p98 走百分位，否则 Min–Max。
 * 业务哨兵值（invalidValues）视同 NaN 排除，避免极值压缩色带区间。
 *
 * 重路径（p2p98 的 2×200k 抽样排序、带哨兵值的 Min–Max 全量扫描）按
 * band 对象 + 模式 + 哨兵集合缓存：影像渲染、直方图、控件标注与导出会在
 * 同一交互帧内各自调用本函数，缓存后同一区间只算一次。band 随 raster
 * 生命周期被 GC 时缓存一并回收，无需手动清理；结果对象为只读共享，勿改。
 *
 * @param {object} band 波段对象
 * @param {string} stretch 'minmax' | 'p2p98' | 'custom'
 * @param {Set<number>|null} [invalidSet] 业务哨兵值集合
 * @param {[number, number]|null} [customRange] 自定义拉伸区间（stretch === 'custom' 时生效）
 */
const stretchCache = new WeakMap();
/** 每个 band 的缓存条目上限（哨兵值逐击键变化会派生新键，防膨胀）。 */
const STRETCH_CACHE_MAX = 64;

/** 缓存键：模式 + 哨兵值集合内容（排序序列化；哨兵个数通常为个位数）。 */
function stretchKey(mode, invalidSet) {
  if (!invalidSet || invalidSet.size === 0) return mode;
  return `${mode}|${[...invalidSet].sort((a, b) => a - b).join(",")}`;
}

/** 重路径缓存包装：命中直接返回，未命中计算后写入。 */
function cachedStretch(band, mode, invalidSet, compute) {
  let cache = stretchCache.get(band);
  if (!cache) {
    cache = new Map();
    stretchCache.set(band, cache);
  }
  const key = stretchKey(mode, invalidSet);
  let result = cache.get(key);
  if (!result) {
    result = compute();
    if (cache.size >= STRETCH_CACHE_MAX) cache.clear();
    cache.set(key, result);
  }
  return result;
}

export function stretchRange(band, stretch, invalidSet = null, customRange = null) {
  if (stretch === "custom" && Array.isArray(customRange)) {
    const [min, max] = customRange;
    // 区间缺失或退化时回落到 Min–Max，避免渲染成单色
    if (Number.isFinite(min) && Number.isFinite(max) && max > min) return { min, max };
  }
  if (stretch === "p2p98") {
    return cachedStretch(band, "p2p98", invalidSet, () => ({
      min: bandPercentile(band, 0.02, 200_000, invalidSet),
      max: bandPercentile(band, 0.98, 200_000, invalidSet),
    }));
  }
  // minmax：无哨兵值时直接用预计算 stats（仅排除 NaN）
  if (!invalidSet || invalidSet.size === 0) {
    return { min: band.stats.min, max: band.stats.max };
  }
  return cachedStretch(band, "minmax", invalidSet, () => {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < band.values.length; i += 1) {
      const v = band.values[i];
      if (Number.isNaN(v) || invalidSet.has(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    // 全部像元被排除时回落到统计区间（渲染为中点色）
    return {
      min: Number.isFinite(min) ? min : band.stats.min,
      max: Number.isFinite(max) ? max : band.stats.max,
    };
  });
}

/** 用色带停靠点拼 CSS 线性渐变，作为色块的底色。 */
export function rampCssGradient(key) {
  const stops = RAMPS[key] ?? [];
  return `linear-gradient(to right, ${
    stops.map((s) => `rgb(${s.rgb.join(",")}) ${Math.round(s.p * 100)}%`).join(", ")
  })`;
}

/** 数据集显示名：优先 id/_id/name/title 属性，否则「列名[行号]」。 */
export function datasetName(dataset, meta) {
  const attrs = dataset.attributes;
  const key = Object.keys(attrs).find((k) => k === "id" || k.endsWith("_id") || k === "name" || k === "title");
  if (key !== undefined) return `${attrs[key]}`;
  return `${dataset.column}[${dataset.rowIndex + 1}]`;
}

/**
 * 当前渲染波段索引（clamp 到有效范围并按序去重）。
 * 单波段渲染返回 [band]；RGB 合成传入三通道索引，重复绑定（如 R=G=B）
 * 只保留一个，避免探针读数重复展示同一波段值。
 */
export function renderBandIndices(raster, { band = 0, channels = null } = {}) {
  const last = Math.max(0, raster.numBands - 1);
  const clamp = (i) => Math.round(Math.min(Math.max(0, Number.isFinite(i) ? i : 0), last));
  const picks = Array.isArray(channels) && channels.length > 0 ? channels : [band];
  return [...new Set(picks.map(clamp))];
}

/**
 * 按渲染模式产出 RGBA（预览与导出共用同一编排）：
 * "single" 走单波段色带，"rgb" 走三通道合成（每通道各自拉伸）。
 * 波段索引越界等无法渲染的情况返回 null，由调用方跳过。
 */
export function renderCurrentToRGBA(raster, options = {}) {
  if (!raster) return null;
  const {
    mode = "single", band = 0, rgb = null, ramp,
    stretch = "minmax", invalidSet = null, customRange = null,
  } = options;
  if (mode === "rgb") {
    const picks = [rgb?.r ?? 0, rgb?.g ?? 1, rgb?.b ?? 2];
    const channels = picks.map((i) => raster.bands[i]);
    if (channels.some((b) => !b)) return null;
    // custom 拉伸区间仅属于单波段模式；RGB 各通道独立拉伸，显式忽略 customRange
    //（stretch === "custom" 时 stretchRange 内部自动回落 Min–Max，与 UI 层回落一致）
    const ranges = channels.map((b) => stretchRange(b, stretch, invalidSet, null));
    return renderCompositeToRGBA(raster, {
      r: picks[0], g: picks[1], b: picks[2], ranges, invalidSet,
    });
  }
  const bandData = raster.bands[band];
  if (!bandData) return null;
  const { min, max } = stretchRange(bandData, stretch, invalidSet, customRange);
  return renderBandToRGBA(raster, band, { min, max, ramp, invalidSet });
}

/** 探针读数行：坐标 + 波段值（行列号 1 基；bands 为渲染波段索引，缺省全波段）。 */
export function makeProbeText(raster, col, row, bands = null) {
  const world = pixelToWorld(raster, col, row);
  const indices = bands ?? raster.bands.map((_, i) => i);
  const values = indices
    .map((i) => raster.bands[i])
    .filter(Boolean)
    .map((b) => `${b.pixelType}:${b.values[row * raster.width + col]}`)
    .join("  ");
  return `${tr("probeAt", { c: col + 1, r: row + 1, x: Number(world.x.toFixed(6)), y: Number(world.y.toFixed(6)) })}  |  ${values}`;
}

/** 重新取数前去掉原 SQL 尾部分号。 */
export function stripTrailingSemicolon(sql) {
  return String(sql ?? "").trim().replace(/;+\s*$/, "");
}
