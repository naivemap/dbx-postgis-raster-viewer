import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  // DBX 沙箱以静态文档加载 ui/，本地 preview.html 亦以相对路径内嵌 iframe
  base: "./",
  plugins: [
    svelte(),
    { name: "dbx-build-signal", closeBundle() { console.log("DBX_UI_BUILD_SUCCESS"); } },
  ],
  build: {
    outDir: "ui",
    emptyOutDir: true,
    // dbx-plugin dev 将 ui/index.html 内联进 srcdoc，CSP 仅允许内联脚本，
    // 分包后的相对 import 会被拒绝，故 dev 模式强制打成单文件。
    ...(mode === "dbx-dev" && { rollupOptions: { output: { inlineDynamicImports: true } } }),
  },
}));
