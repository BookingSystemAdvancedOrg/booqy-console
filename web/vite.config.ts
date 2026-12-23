/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { helpCorpusPlugin } from "./scripts/help-corpus.mjs";
import { devBadgePlugin, isDevBuild } from "./scripts/dev-badge.mjs";
import { noBrandBlurPlugin } from "./scripts/no-blur.mjs";
import { WHATS_NEW, latestN } from "./src/whatsNew.ts";

/**
 * "What's new": embeds the highest n as __WHATS_NEW_N__ and writes the whole
 * list as whats-new.json to dist (the deploy uploads it with no-cache). In
 * dev the dev server serves the same file.
 */
function whatsNewPlugin(): Plugin {
  const json = JSON.stringify({ entries: WHATS_NEW });
  return {
    name: "booqy-whats-new",
    config: () => ({ define: { __WHATS_NEW_N__: JSON.stringify(latestN(WHATS_NEW)) } }),
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "whats-new.json", source: json });
    },
    configureServer(server) {
      server.middlewares.use("/whats-new.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-cache");
        res.end(json);
      });
    },
  };
}

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // No CSS blur from the vendored brand sheet either (real glass, scripts/no-blur.mjs).
    noBrandBlurPlugin(),
    helpCorpusPlugin(),
    whatsNewPlugin(),
    // DEV badge on the app icons, dev only: the dev server or a deploy with
    // VITE_ENVIRONMENT=dev. Prod and anything unknown stay untouched.
    devBadgePlugin({
      root,
      devIconPath: `${root}../desktop/dev-icon.cjs`,
      decide: (command, m) =>
        isDevBuild({ command, mode: m, environment: loadEnv(mode, root, "").VITE_ENVIRONMENT }),
    }),
  ],
  server: { port: 5173, strictPort: true }, // 5173 is an allowed sign-in callback outside prod
  build: { sourcemap: false },
  test: {
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
    // Slot tests import whole pages: more than 5 s on a busy machine.
    testTimeout: 15_000,
    include: ["src/**/*.test.{ts,tsx}"],
  },
}));
