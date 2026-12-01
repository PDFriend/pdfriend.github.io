import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// base "./" makes the build work from any GitHub Pages path (https://<user>.github.io/<repo>/).
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { target: "esnext" },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["mupdf"], esbuildOptions: { target: "esnext" } },
});
