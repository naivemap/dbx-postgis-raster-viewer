/**
 * 单波段直方图（按需计算，不在解码期预计算）。
 *
 * 只依赖 band.values（Float64Array），不依赖渲染层与 i18n，便于单测复用。
 * 区间由调用方传入（UI 侧用 stretchRange 对齐拉伸语义、排除业务哨兵值）；
 * 像元数超过 sampleCap 时按步长抽样，stride/sampled 回传给调用方做展示说明。
 */

/** 默认分箱数。 */
export const HISTOGRAM_BINS = 64;

/** 默认抽样上限（与 bandPercentile 一致）。 */
export const HISTOGRAM_SAMPLE_CAP = 200_000;

/**
 * 计算单波段直方图。
 *
 * @param {{values?: Float64Array, stats?: {min:number,max:number}}} band 波段对象
 * @param {object} [options]
 * @param {number} [options.bins=64] 分箱数（下限 1）
 * @param {[number, number]|null} [options.range] 统计区间；缺省回落 stats.min/max
 * @param {Set<number>|null} [options.invalidSet] 业务哨兵值，命中视同 NaN 排除
 * @param {number} [options.sampleCap=200000] 抽样上限
 * @param {boolean} [options.clip=false] 是否丢弃区间外像元（缩放时用，避免堆到首末箱）
 * @returns {{counts: Uint32Array, lo:number, hi:number, bins:number,
 *   stride:number, valid:number, sampled:boolean}}
 *   counts 为抽样命中数；常数波段（min === max）返回单箱，bins === 1；
 *   无有效像元时 counts 长度为 0（或全 0），调用方据 valid 判断空态。
 */
export function computeHistogram(band, {
  bins = HISTOGRAM_BINS,
  range = null,
  invalidSet = null,
  sampleCap = HISTOGRAM_SAMPLE_CAP,
  clip = false,
} = {}) {
  const empty = {
    counts: new Uint32Array(0),
    lo: NaN,
    hi: NaN,
    bins: 0,
    stride: 1,
    valid: 0,
    sampled: false,
  };

  const values = band?.values;
  if (!values || values.length === 0) return empty;

  const binCount = Math.max(1, Math.floor(bins) || 1);
  const stats = band.stats ?? {};
  const lo = Number.isFinite(range?.[0]) ? range[0] : stats.min;
  const hi = Number.isFinite(range?.[1]) ? range[1] : stats.max;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { ...empty, lo, hi };

  const stride = values.length > sampleCap ? Math.ceil(values.length / sampleCap) : 1;
  const sampled = stride > 1;
  const span = hi - lo;

  // 常数波段：无法划分区间，全部有效像元归入单箱（bins === 1，宽度由 UI 铺满）。
  if (!(span > 0)) {
    let valid = 0;
    for (let i = 0; i < values.length; i += stride) {
      const v = values[i];
      if (Number.isNaN(v)) continue;
      if (invalidSet && invalidSet.has(v)) continue;
      if (clip && (v < lo || v > hi)) continue;
      valid += 1;
    }
    return {
      counts: valid > 0 ? new Uint32Array([valid]) : new Uint32Array(0),
      lo,
      hi,
      bins: valid > 0 ? 1 : 0,
      stride,
      valid,
      sampled,
    };
  }

  const counts = new Uint32Array(binCount);
  let valid = 0;
  for (let i = 0; i < values.length; i += stride) {
    const v = values[i];
    if (Number.isNaN(v)) continue;
    if (invalidSet && invalidSet.has(v)) continue;
    // 缩放窗口外的像元直接丢弃，否则会全部堆到首末箱造成失真。
    if (clip && (v < lo || v > hi)) continue;
    // 上界并入末箱（v === hi 时 k 会等于 binCount），下界越界钳到首箱。
    let k = Math.floor(((v - lo) / span) * binCount);
    if (k < 0) k = 0;
    else if (k >= binCount) k = binCount - 1;
    counts[k] += 1;
    valid += 1;
  }
  return { counts, lo, hi, bins: binCount, stride, valid, sampled };
}
