import { defineConfig } from "vite";

// Both frontends can start at once without writing the same optimized dependencies.
export default defineConfig({ cacheDir: "../node_modules/.vite-frame-jury" });
