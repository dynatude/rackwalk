import type { IncomingMessage } from "node:http";
import { STATE_SYNC_PATH } from "@rackwalk/contract";
import { defineConfig, type ProxyOptions } from "vite";

// The Rackwalk_Backend that the development server proxies to. The default is the publicUrl of the
// example Backend_Configuration (packages/backend/config/example.simulated.json), which serves
// HTTPS only since access-and-audit. Set RACKWALK_BACKEND_URL to point the development server at
// another backend; its origin must equal that backend's `server.publicUrl`.
const backendUrl = process.env.RACKWALK_BACKEND_URL ?? "https://localhost:8081";
const backendOrigin = new URL(backendUrl).origin;

/** Whether an Origin header names a page on this machine, as the development server's does. */
function isLoopbackOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

/**
 * The backend's gate rejects every state-changing request and every State_Sync socket whose
 * `Origin` differs from its `server.publicUrl` (access-and-audit design choice 4). The browser
 * sends the development server's origin, so the proxy replaces it with the backend's, but only for
 * a page on this machine: a request from any other site keeps its Origin and is still rejected.
 */
function rewriteLoopbackOrigin(
  proxyReq: { setHeader(name: string, value: string): unknown },
  req: IncomingMessage,
): void {
  const origin = req.headers.origin;
  if (typeof origin === "string" && isLoopbackOrigin(origin)) {
    proxyReq.setHeader("origin", backendOrigin);
  }
}

/** One proxy entry to the backend. */
function toBackend(ws: boolean): ProxyOptions {
  return {
    target: backendUrl,
    ws,
    changeOrigin: true,
    // The development certificate of the example is self-signed or from a local CA.
    secure: false,
    configure: (proxy) => {
      proxy.on("proxyReq", (proxyReq, req) => rewriteLoopbackOrigin(proxyReq, req));
      proxy.on("proxyReqWs", (proxyReq, req) => rewriteLoopbackOrigin(proxyReq, req));
    },
  };
}

export default defineConfig({
  build: {
    // dist/types holds the declarations that `tsc -b` emits; the bundle goes beside it, so the
    // Vite build never empties the output of the TypeScript build.
    outDir: "dist/app",
    emptyOutDir: true,
  },
  server: {
    // The browser talks only to the Rackwalk_Backend (Assumption 4). In development, Vite serves
    // the client and forwards the hall data and Session routes (`/api`), the sign-in and
    // Cloud_Sign_In routes (`/auth`), and the State_Sync WebSocket to the backend. The State_Sync
    // path comes first, because Vite uses the first proxy entry that matches.
    //
    // The Identity_Provider returns the browser to the backend's own `/auth/callback`, so after a
    // sign-in the browser is on the backend's origin: open the development server's URL again.
    // The Session cookie is set for the host, not the port, so it reaches the development server
    // on the same host name (use `localhost` for both).
    proxy: {
      [STATE_SYNC_PATH]: toBackend(true),
      "/api": toBackend(false),
      "/auth": toBackend(false),
    },
  },
});
