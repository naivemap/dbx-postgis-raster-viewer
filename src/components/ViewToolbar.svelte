<script>
  /**
   * 视图区工具栏：左侧「影像 / 像元值表」页签，右侧扩展工具位（当前为导出下拉）。
   * 下拉展开状态、点击外部 / Esc 关闭逻辑内聚在组件内；导出动作以回调上抛，
   * Workbench 只负责接线，后续新工具直接追加到 .view-actions 槽位。
   */
  import { tr } from "../i18n.mjs";

  let {
    view = $bindable("image"), // "image" | "grid"
    canExport = false,         // 是否有可导出的已解码栅格
    onExportPng = () => {},
    onExportCsv = () => {},
    onExportJson = () => {},
    onExportMarkdown = () => {},
  } = $props();

  let open = $state(false);  // 导出下拉是否展开
  let rootEl = $state(null); // 组件根（bind:this），用于点击外部关闭

  // 下拉展开期间：点击组件外部或按 Esc 收起；卸载监听随 effect 自动清理。
  $effect(() => {
    if (!open) return;
    const onPointerDown = (event) => {
      if (rootEl && !rootEl.contains(event.target)) open = false;
    };
    const onKeydown = (event) => {
      if (event.key === "Escape") open = false;
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeydown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeydown);
    };
  });

  // 栅格失效（切换数据集 / 超预算未解码）时收起，避免菜单挂在禁用按钮下。
  $effect(() => {
    if (!canExport) open = false;
  });

  /** 菜单项统一入口：先收起再执行动作。 */
  function run(action) {
    open = false;
    action();
  }
</script>

<div class="view-toolbar" bind:this={rootEl}>
  <div class="view-tabs">
    <button type="button" class:active={view === "image"} onclick={() => (view = "image")}>
      {tr("viewImage")}
    </button>
    <button type="button" class:active={view === "grid"} onclick={() => (view = "grid")}>
      {tr("viewGrid")}
    </button>
  </div>
  <div class="view-actions">
    <div class="export-menu">
      <button
        type="button" class="ghost" disabled={!canExport}
        aria-haspopup="menu" aria-expanded={open}
        onclick={() => (open = !open)}
      >
        {tr("export")}
        <svg class="caret" width="9" height="6" viewBox="0 0 9 6" aria-hidden="true">
          <path
            d="M1.5 1.5 L4.5 4.5 L7.5 1.5"
            fill="none" stroke="currentColor" stroke-width="1.4"
            stroke-linecap="round" stroke-linejoin="round"
          />
        </svg>
      </button>
      {#if open}
        <div class="export-menu-list" role="menu">
          <button type="button" role="menuitem" title={tr("exportPngHint")}
            onclick={() => run(onExportPng)}>{tr("exportPng")}</button>
          <button type="button" role="menuitem" title={tr("exportCsvHint")}
            onclick={() => run(onExportCsv)}>{tr("exportCsv")}</button>
          <button type="button" role="menuitem" title={tr("exportJsonHint")}
            onclick={() => run(onExportJson)}>{tr("exportJson")}</button>
          <button type="button" role="menuitem" title={tr("exportMarkdownHint")}
            onclick={() => run(onExportMarkdown)}>{tr("exportMarkdown")}</button>
        </div>
      {/if}
    </div>
  </div>
</div>
