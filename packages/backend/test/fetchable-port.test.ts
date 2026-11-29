// Tests of the port choice of the test backends (`test/support/fetchable-port.ts`).
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { FETCH_BAD_PORTS, fetchablePort } from "./support/fetchable-port.js";

function listenOn(port: number): Promise<string> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
      server.close(() => resolve("listening"));
    });
  });
}

describe("fetchablePort", () => {
  it("gives a free port that fetch accepts and that can be listened on at once", async () => {
    const port = await fetchablePort("127.0.0.1");
    expect(port).toBeGreaterThan(0);
    expect(FETCH_BAD_PORTS.has(port)).toBe(false);
    expect(await listenOn(port)).toBe("listening");
  });

  it("lists the bad ports of the Fetch Standard that an ephemeral range can hold", () => {
    for (const port of [1719, 2049, 5060, 6000, 6566, 6665, 6669, 6697, 10080]) {
      expect(FETCH_BAD_PORTS.has(port)).toBe(true);
    }
  });
});
