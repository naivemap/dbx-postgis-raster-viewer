/**
 * 导出工具（纯函数）：世界文件、像元值 CSV、统计/直方图 JSON、统计 Markdown。
 *
 * 不依赖 DOM 与 i18n：CSV 表头与 JSON 字段用稳定英文标识，便于 GIS / 数据分析
 * 工具读取；供 Workbench（下载）与 Node 单测（字符串断言）共用。
 * 数值按最短往返表示输出，不做 UI 的显示位数舍入，避免导出数据失真。
 */

import { computeHistogram } from "./histogram.mjs";

/** 有限值 → 字符串；NaN / ±Infinity → 空串（CSV 中表示无效像元）。 */
function num(v) {
  return Number.isFinite(v) ? String(v) : "";
}

/** Markdown 表格里的数值：非有限值显示为 —。 */
function mdNum(v) {
  return Number.isFinite(v) ? String(v) : "—";
}

/** JSON 不接受 NaN/Infinity，统一转为 null。 */
function finiteOrNull(v) {
  return Number.isFinite(v) ? v : null;
}

/**
 * ESRI 世界文件（.pngw/.tfw）六行内容：
 *   A  像素 X 尺寸（scaleX）
 *   D  Y 方向旋转（skewY）
 *   B  X 方向旋转（skewX）
 *   E  像素 Y 尺寸（scaleY，北向上为负）
 *   C  左上角像元中心 X（ipX + 0.5·scaleX + 0.5·skewX）
 *   F  左上角像元中心 Y（ipY + 0.5·skewY + 0.5·scaleY）
 *
 * @param {object} raster decodeRasterWkb 输出（或同构元数据）
 * @returns {string|null} 六行文本；地理参考含非有限值时返回 null
 */
export function worldFileText(raster) {
  if (!raster) return null;
  const { scaleX, scaleY, ipX, ipY, skewX, skewY } = raster;
  const values = [
    scaleX,
    skewY,
    skewX,
    scaleY,
    ipX + 0.5 * scaleX + 0.5 * skewX,
    ipY + 0.5 * skewY + 0.5 * scaleY,
  ];
  if (values.some((v) => !Number.isFinite(v))) return null;
  return `${values.map((v) => String(v)).join("\n")}\n`;
}

/**
 * 像元值 CSV：表头 row,col,band_1..band_N（行列号 1 基，与像元值表一致）。
 * nodata（解码层已归一为 NaN）、±Infinity（浮点上溢的无效像元）与业务哨兵值
 * 均留空，便于下游按缺失值处理。
 *
 * 拼接方式：所有字段作为片段 push 进同一数组、末尾单次 join("")——引擎对纯
 * 字符串数组的 join 做单次分配优化，相比逐像元 join 再整体 join 少一份完整
 * 文本副本与大栅格下数量级的临时数组。
 *
 * @param {object} raster decodeRasterWkb 输出
 * @param {object} [options]
 * @param {Set<number>|number[]|null} [options.invalidValues] 业务哨兵值集合
 * @returns {string} UTF-8 CSV 文本（含表头，末尾换行）
 */
export function pixelsToCsv(raster, { invalidValues = null } = {}) {
  if (!raster) return "";
  const invalidSet = invalidValues instanceof Set
    ? invalidValues
    : (invalidValues ? new Set(invalidValues) : null);
  const headers = ["row", "col", ...raster.bands.map((_, i) => `band_${i + 1}`)];
  const parts = [headers.join(","), "\n"];
  for (let row = 0; row < raster.height; row += 1) {
    for (let col = 0; col < raster.width; col += 1) {
      const offset = row * raster.width + col;
      parts.push(row + 1, ",", col + 1);
      for (const band of raster.bands) {
        const v = band.values[offset];
        parts.push(",", Number.isNaN(v) || invalidSet?.has(v) ? "" : num(v));
      }
      parts.push("\n");
    }
  }
  return parts.join("");
}

/**
 * 统计 + 直方图 JSON。
 *
 * 直方图按各波段自身统计区间（stats.min/max）计算，与界面当前拉伸设置无关，
 * 保证导出数据稳定可复现；业务哨兵值一并排除。像元数超过抽样上限时
 * stride/sampled 标明抽样情况。
 *
 * @param {object} raster decodeRasterWkb 输出
 * @param {object} [options]
 * @param {Set<number>|number[]|null} [options.invalidValues] 业务哨兵值集合
 * @param {object|null} [options.source] 数据来源描述（数据集名、列、行等），原样写入
 * @param {string} [options.exportedAt] 覆盖导出时间戳（ISO 串）；缺省取当前时间。
 *   注入化便于单测做全量快照断言，运行时无需传入
 * @returns {object|null} 可直接 JSON.stringify 的对象
 */
export function buildExportJson(raster, { invalidValues = null, source = null, exportedAt = null } = {}) {
  if (!raster) return null;
  const invalidSet = invalidValues instanceof Set
    ? invalidValues
    : (invalidValues ? new Set(invalidValues) : null);

  const bands = raster.bands.map((band) => {
    const hist = computeHistogram(band, { invalidSet });
    return {
      band: band.index + 1,
      pixelType: band.pixelType,
      hasNodata: band.hasNodata,
      nodata: finiteOrNull(band.nodata),
      stats: {
        min: finiteOrNull(band.stats.min),
        max: finiteOrNull(band.stats.max),
        mean: finiteOrNull(band.stats.mean),
        stddev: finiteOrNull(band.stats.stddev),
        valid: band.stats.count,
        nodata: band.stats.nodataCount,
      },
      histogram: hist.valid > 0
        ? {
            lo: finiteOrNull(hist.lo),
            hi: finiteOrNull(hist.hi),
            bins: hist.bins,
            stride: hist.stride,
            sampled: hist.sampled,
            valid: hist.valid,
            counts: Array.from(hist.counts),
          }
        : null,
    };
  });

  return {
    exportedAt: exportedAt ?? new Date().toISOString(),
    source: source ?? null,
    raster: {
      width: raster.width,
      height: raster.height,
      bands: raster.numBands,
      srid: raster.srid,
      extent: raster.extent ?? null,
      scaleX: finiteOrNull(raster.scaleX),
      scaleY: finiteOrNull(raster.scaleY),
      ipX: finiteOrNull(raster.ipX),
      ipY: finiteOrNull(raster.ipY),
      skewX: finiteOrNull(raster.skewX),
      skewY: finiteOrNull(raster.skewY),
      littleEndian: raster.littleEndian,
      byteLength: raster.byteLength,
    },
    bands,
  };
}

/**
 * 分波段统计 Markdown 表格（统计项为行、波段为列，与右侧统计面板同构）。
 *
 * @param {object} raster decodeRasterWkb 输出
 * @returns {string} Markdown 表格；无波段时返回空串
 */
export function buildStatsMarkdown(raster) {
  if (!raster || !raster.bands?.length) return "";
  const header = ["Band", "Type", "Min", "Max", "Mean", "StdDev", "Valid", "Nodata"];
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
  ];
  for (const band of raster.bands) {
    lines.push(`| ${
      [
        band.index + 1,
        band.pixelType,
        mdNum(band.stats.min),
        mdNum(band.stats.max),
        mdNum(band.stats.mean),
        mdNum(band.stats.stddev),
        band.stats.count,
        band.stats.nodataCount,
      ].join(" | ")
    } |`);
  }
  return lines.join("\n");
}

/**
 * 导出文件名：把数据集名中的路径/空白等非法字符替换为下划线，限长 80 字符
 * （避免触碰文件系统 255 字节名长限制，给扩展名与多次下载留余量）。
 */
export function exportBaseName(name) {
  const cleaned = String(name ?? "")
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80)
    .replace(/_+$/, "");
  return cleaned || "raster";
}
