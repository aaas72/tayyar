import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Vite 8 transforms TSX itself (automatic JSX runtime), so no React plugin is needed.
  oxc: { jsx: { runtime: "automatic" } },
  // Same alias as tsconfig.json "paths".
  resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    restoreMocks: true,
    unstubGlobals: true,
  },
});
