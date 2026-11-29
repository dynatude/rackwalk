// A free TCP port that Node's `fetch` accepts, for test backends that would listen on port 0.
//
// Node's `fetch` (undici) refuses the "bad ports" of the Fetch Standard
// (https://fetch.spec.whatwg.org/#bad-port) with `TypeError: fetch failed` and the cause
// `Error: bad port`. Port 0 lets the operating system pick the port, and its dynamic range can
// hold bad ports: on Windows the range can start at 1024 (`netsh int ipv4 show dynamicport tcp`),
// which holds 1719, 2049, 5060, 6000, 6665 to 6669, 10080, and others. The system hands the ports
// out in turn, so a full test run, which opens thousands of sockets, walks through the range and
// sooner or later gives a test backend a bad port.
//
// `fetchablePort(host)` listens on port 0 until the system gives a port that is not bad, holding
// each bad port while it asks again so that the system does not give it a second time, and then
// closes every probe and returns the good port. A probe that only listened leaves no TIME_WAIT
// behind, so the caller can listen on the port at once. The system hands out the next free port
// to the next socket, not the one just closed, so another socket taking the port in between is
// unlikely, as with any port chosen ahead of time.
import { createServer, type Server } from "node:net";

/** The bad ports of the Fetch Standard, which `fetch` refuses. */
export const FETCH_BAD_PORTS: ReadonlySet<number> = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]);

/** How many ports to ask for before giving up; far more than the bad ports of any range. */
const MAX_ATTEMPTS = 200;

function listenOnFreePort(host: string): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ host, port: 0, exclusive: true }, () => {
      server.off("error", reject);
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("the port probe has no TCP address"));
        return;
      }
      resolve({ server, port: address.port });
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((done) => server.close(() => done()));
}

/** A free port on `host` that `fetch` accepts (file header). */
export async function fetchablePort(host: string): Promise<number> {
  const probes: Server[] = [];
  try {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const probe = await listenOnFreePort(host);
      probes.push(probe.server);
      if (!FETCH_BAD_PORTS.has(probe.port)) return probe.port;
    }
    throw new Error(`no port that fetch accepts in ${MAX_ATTEMPTS} attempts on ${host}`);
  } finally {
    await Promise.all(probes.map(close));
  }
}
