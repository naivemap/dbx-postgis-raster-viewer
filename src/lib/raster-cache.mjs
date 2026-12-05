/**
 * 解码结果缓存（hex → raster，LRU）。
 *
 * 同一数据集在「列表缩略图」与「选中主视图」两条路径各自全量解码，
 * 来回切换数据集也会逐次重解码；WKB hex 字符串是稳定缓存键。
 * raster 是解码后的只读对象（UI 各层只读，无 mutation），可安全共享；
 * 失败的解码不缓存（下次重试），预算拦截留在调用方（budget.mjs），
 * 进入缓存的 raster 必已通过某次预算检查。
 */
import { decodeRasterWkb } from "./wkb-raster.mjs";

const MAX_ENTRIES = 4;
/**
 * 缓存总内存预算（64MB）：值侧为像元字节（像元数 × 8B × 波段数），
 * 键侧为 hex 字符串（ASCII 单字节紧凑存储，长度 ≈ WKB 字节数 × 2，
 * 单键最高 2 × DECODE_MAX_BYTES = 16MB）——两侧都必须计入驱逐预算。
 */
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

/** hex → raster；Map 插入序即 LRU 序（命中时 delete + set 提到最新端）。 */
const cache = new Map();

function rasterBytes(raster) {
  let total = 0;
  for (const band of raster.bands) total += band.values.byteLength;
  return total;
}

/** 单条缓存条目内存：hex 键长度 + raster 像元字节。 */
function entryBytes(key, raster) {
  return key.length + rasterBytes(raster);
}

/** 驱逐到条数与字节预算内；至少保留 1 条（防御极端单条超预算时清空）。 */
function evict() {
  let total = 0;
  for (const [key, raster] of cache) total += entryBytes(key, raster);
  while (cache.size > 1 && (cache.size > MAX_ENTRIES || total > MAX_TOTAL_BYTES)) {
    const oldestKey = cache.keys().next().value;
    total -= entryBytes(oldestKey, cache.get(oldestKey));
    cache.delete(oldestKey);
  }
}

/**
 * 带缓存的解码：命中返回共享对象（只读语义），未命中全量解码后写入。
 * @param {string} hex WKB hex（dataset.hex）
 * @returns 解码后的栅格对象；输入不合法时抛错（与 decodeRasterWkb 一致）
 */
export function decodeCached(hex) {
  const hit = cache.get(hex);
  if (hit) {
    cache.delete(hex);
    cache.set(hex, hit);
    return hit;
  }
  const raster = decodeRasterWkb(hex);
  cache.set(hex, raster);
  evict();
  return raster;
}

/** 清空缓存（测试隔离用）。 */
export function clearRasterCache() {
  cache.clear();
}
