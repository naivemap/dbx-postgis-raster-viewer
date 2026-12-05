/**
 * 悬浮滚动条（overlay scrollbar）：隐藏原生滚动条（宽高置 0，不占布局），
 * 在容器内锚定自绘轨道 + thumb——悬停显形、可拖拽、点击轨道跳转。
 *
 * 设计要点：
 * - thumb 挂在滚动容器内部，轨道随 scroll 事件锚回 scrollTop/scrollLeft
 *   （与 grid-table.mjs 冻结表头同款手法），始终贴住可视区边缘。
 * - 显隐由 .ovsb--active（容器 hover / 拖拽中）驱动 CSS opacity 过渡；
 *   非激活态 pointer-events:none，不遮挡内容右缘交互（影像点击等）。
 * - 尺寸监测：ResizeObserver（容器 + 直接子元素）+ MutationObserver
 *   （childList 变化后重建子元素观察）；悬停期间另有 rAF 轮询兜底
 *   无事件的纯文本内容变化（如 .probe 读数行）。
 * - 框架无关、零依赖；签名与 Svelte action 兼容：use:overlayScrollbar。
 */

const INSET = 2;       // thumb 距视口边缘留白（px）
const THUMB_MIN = 24;  // thumb 最小长度，防止长内容时缩成一点
const POLL_MS = 100;   // 悬停期间轮询间隔：兜底无事件的内容变化

export function overlayScrollbar(el) {
  el.classList.add("ovsb");

  /** 每个滚动轴向一组轨道几何缓存（值未变化时跳过 DOM 写入）。 */
  const axes = [true, false].map((vertical) => {
    const track = document.createElement("div");
    const thumb = document.createElement("div");
    track.className = `ovsb__track ovsb__track--${vertical ? "v" : "h"}`;
    thumb.className = "ovsb__thumb";
    track.append(thumb);
    el.append(track);
    return { vertical, track, thumb, key: "" };
  });

  /** 轴向度量：视口尺寸 / 内容总长 / 当前滚动位置。 */
  const metrics = (vertical) =>
    vertical
      ? { view: el.clientHeight, total: el.scrollHeight, pos: el.scrollTop }
      : { view: el.clientWidth, total: el.scrollWidth, pos: el.scrollLeft };
  const setPos = (vertical, v) => { if (vertical) el.scrollTop = v; else el.scrollLeft = v; };
  const clampMax = (v, max) => Math.max(0, Math.min(max, v));

  /** 重算一条轴：轨道锚定 + thumb 几何；不可滚动时收起轨道。 */
  function refreshAxis(a) {
    const { view, total, pos } = metrics(a.vertical);
    const key = `${view}:${total}:${pos}`;
    if (key === a.key) return;
    a.key = key;
    const max = total - view;
    a.track.hidden = max <= 1;
    if (max <= 1) return;
    a.span = view - INSET * 2;
    a.len = Math.max(THUMB_MIN, Math.round((a.span * view) / total));
    a.max = max;
    const offset = INSET + (pos / max) * (a.span - a.len);
    if (a.vertical) {
      a.track.style.top = `${pos}px`;
      a.track.style.height = `${view}px`;
      a.thumb.style.top = `${offset}px`;
      a.thumb.style.height = `${a.len}px`;
    } else {
      a.track.style.left = `${pos}px`;
      a.track.style.width = `${view}px`;
      a.thumb.style.left = `${offset}px`;
      a.thumb.style.width = `${a.len}px`;
    }
  }
  const refresh = () => { for (const a of axes) refreshAxis(a); };

  // ---------------------------------------------------------------- 显隐与轮询
  let looping = false;
  let lastPoll = 0;
  function poll(now) {
    if (!looping) return;
    if (now - lastPoll >= POLL_MS) { lastPoll = now; refresh(); }
    requestAnimationFrame(poll);
  }
  function activate() {
    el.classList.add("ovsb--active");
    schedule();
    if (!looping) { looping = true; lastPoll = 0; requestAnimationFrame(poll); }
  }
  function deactivate() {
    el.classList.remove("ovsb--active");
    looping = false;
  }

  // --------------------------------------------------------------------- 拖拽
  let dragging = null; // { axis, pointer, startScroll, max, span, len }
  for (const a of axes) {
    a.track.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || a.track.hidden) return;
      e.preventDefault();
      const { view, total, pos } = metrics(a.vertical);
      const max = total - view;
      const span = view - INSET * 2;
      const len = Math.max(THUMB_MIN, Math.round((span * view) / total));
      const rect = a.track.getBoundingClientRect();
      const pointer = a.vertical ? e.clientY : e.clientX;
      let startScroll = pos;
      if (e.target !== a.thumb) {
        // 点击轨道：把 thumb 中心跳到点击处，随后可直接继续拖拽
        const travel = Math.max(1, span - len);
        const click = pointer - (a.vertical ? rect.top : rect.left) - INSET - len / 2;
        startScroll = clampMax(Math.round((click / travel) * max), max);
        setPos(a.vertical, startScroll);
      }
      dragging = { axis: a, pointer, startScroll, max, span, len };
      a.thumb.classList.add("is-dragging");
      a.track.setPointerCapture(e.pointerId);
      activate();
    });
    a.track.addEventListener("pointermove", (e) => {
      if (!dragging || dragging.axis !== a) return;
      const travel = Math.max(1, dragging.span - dragging.len);
      const delta = (a.vertical ? e.clientY : e.clientX) - dragging.pointer;
      setPos(a.vertical, clampMax(dragging.startScroll + (delta / travel) * dragging.max, dragging.max));
      refresh();
    });
    const endDrag = (e) => {
      if (!dragging || dragging.axis !== a) return;
      dragging = null;
      a.thumb.classList.remove("is-dragging");
      if (a.track.hasPointerCapture(e.pointerId)) a.track.releasePointerCapture(e.pointerId);
      // 拖拽期间鼠标可能已离开容器：仅在容器外时收起
      if (!el.matches(":hover")) deactivate();
    };
    a.track.addEventListener("pointerup", endDrag);
    a.track.addEventListener("pointercancel", endDrag);
  }

  // ------------------------------------------------------------- 事件与观测
  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; refresh(); }); };
  const onMouseLeave = () => { if (!dragging) deactivate(); };

  el.addEventListener("scroll", schedule, { passive: true });
  el.addEventListener("mouseenter", activate);
  el.addEventListener("mouseleave", onMouseLeave);

  const ro = new ResizeObserver(schedule);
  const observeChildren = () => {
    for (const child of el.children) {
      if (!child.classList.contains("ovsb__track")) ro.observe(child);
    }
  };
  ro.observe(el);
  observeChildren();
  const mo = new MutationObserver(() => { observeChildren(); schedule(); });
  mo.observe(el, { childList: true });

  schedule();

  function destroy() {
    deactivate();
    cancelAnimationFrame(raf);
    ro.disconnect();
    mo.disconnect();
    el.removeEventListener("scroll", schedule);
    el.removeEventListener("mouseenter", activate);
    el.removeEventListener("mouseleave", onMouseLeave);
    for (const a of axes) a.track.remove();
    el.classList.remove("ovsb", "ovsb--active");
  }
  return { destroy };
}
