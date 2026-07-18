import { defineConfig } from "vite";

/** Upstream Cortex WebSocket (Node side of the proxy accepts self-signed TLS). */
const EMOTIV_WS_TARGET = "wss://127.0.0.1:6868";

export default defineConfig({
  server: {
    port: 3001,
    open: true,
    proxy: {
      "/emotiv": {
        target: EMOTIV_WS_TARGET,
        changeOrigin: true,
        ws: true,
        secure: false,
        rewrite: () => "/",
      },
    },
  },
});
