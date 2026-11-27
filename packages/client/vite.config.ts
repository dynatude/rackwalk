import { STATE_SYNC_PATH } from "@rackwalk/contract";
import { defineConfig } from "vite";

// The Rackwalk_Backend that the development server proxies to. The default is the address of the
// example Backend_Configuration (packages/backend/config/example.simulated.json, port 8081).
// Set RACKWALK_BACKEND_URL to point the development server at another backend.
const backendUrl = process.env.RACKWALK_BACKEND_URL ?? "http://127.0.0.1:8081";

export default defineConfig({
  build: {
    // dist/types holds the declarations that `tsc -b` emits; the bundle goes beside it, so the
    // Vite build never empties the output of the TypeScript build.
    outDir: "dist/app",
    emptyOutDir: true,
  },
  server: {
    // The browser talks only to the Rackwalk_Backend (Assumption 4). In development, Vite serves
    // the client and forwards the hall data routes and the State_Sync WebSocket to the backend.
    // The State_Sync path comes first, because Vite uses the first proxy entry that matches.
    proxy: {
      [STATE_SYNC_PATH]: { target: backendUrl, ws: true, changeOrigin: true },
      "/api": { target: backendUrl, changeOrigin: true },
    },
  },
});
