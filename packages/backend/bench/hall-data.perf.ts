// The Requirement 7 benchmark (tasks.md, task 17.3; design.md, "Performance and scale budget" and
// "Performance tests"; Req 7.1, 7.2). A run-once script: `npm run bench` at the root runs it through
// `vitest.bench.config.ts`, and `npm test` never runs it. It prints the measured times in a table
// and fails when a measured time exceeds its bound. It never loosens a bound.
//
// The Data_Hall. The scale hall of `bench/support/scale-hall.ts`, which the client benchmark also
// uses: the whole backend runs in-process through `createBackend`, with the Compute_Extension and
// the fixture Extension (`test/support/fixture-extension.ts`) enabled, real time, real timers, a
// SQLite file in a temporary directory, and the server on an ephemeral port of 127.0.0.1, serving
// no client. One seeded simulated Cloud_Connection with one Region of 4 Availability_Zones gives
// one Data_Hall at the scale target of the hall-model Introduction (`SCALE_TARGET`): 2,000 Hosts,
// 20,000 VMs, 20,500 Extension Equipment items (500 Fixture_Appliances, 20,000 Fixture_Resources),
// 4,000 Extension entities without Equipment (Fixture_Segments), 130,000 Components (Fixture_Ports
// and Fixture_Interfaces), 25,000 Links (Fixture_Cables), and 500,000 memberships, through the
// counts `FIXTURE_SCALE_COUNTS`. The benchmark checks these counts in the served state before it
// measures. Migration_Rate and Fault_Rate are 0 and the simulation ticker never ticks, so nothing
// changes but what the benchmark sends. The Refresh_Interval is 300 seconds, the longest allowed,
// so no full refresh or interval recompute falls inside a measurement once the first refresh is
// applied; the benchmark checks that each measured update is the only one published.
//
// 7.1 ("WHEN the Rackwalk_Client requests the Layout and state of a Data_Hall within the scale
// target ... THE Rackwalk_Backend SHALL respond within 8 seconds"). Measured over real HTTP, with
// `Accept-Encoding: gzip` as every supported browser sends it, from the moment the request is
// written until the last byte of the response has arrived. Three requests, each against the bound:
// - the first request after the first full refresh: the HallDataService builds the response lazily
//   at the first request after a change, so this request pays the assembly from the WorldState
//   (`layoutAndStateOf`), the JSON serialization, the gzip compression, and the transfer;
// - the second request, which receives the memoized gzip copy;
// - the first request after the 7.2 updates changed the Data_Hall, which pays the build again.
// For the first request, the table also gives the in-process times of the assembly, the
// serialization, and the compression, measured afterwards on the same WorldState.
//
// 7.2 ("WHILE 50 Users are connected and every Data_Hall is within the scale target, THE State_Sync
// SHALL deliver each update that holds the changes of Change_Events ... to every connected
// Rackwalk_Client within 20 seconds of the Rackwalk_Backend receiving the first of those
// Change_Events"). 50 `ws` clients, each a Member signed in through the sign-in routes with its
// own Session, connect to the State_Sync socket over
// real WebSockets with permessage-deflate, as browsers do, and each opens the Data_Hall. The probe
// around the Simulated_Adapter (`probingConstructor`, `ScaleChanges` in `bench/support/
// scale-hall.ts`) delivers 1,000 Change_Events at once through
// the adapter's Change_Event subscription, as a provider would: each gives new values of one
// distinct Hall_Item, built from the values that the Simulated_Adapter reported in the full read,
// with one changed Health_Signal (400 VMs to fault, 250 Fixture_Ports to a 100% error rate, 200
// Fixture_Interfaces and 100 Fixture_Resources to warning, and 50 Fixture_Cables to a 10 dB loss).
// The State_Sync groups them into one update (Req 8.11), whose `hall` part holds the 1,000 changed
// Hall_Items with the Health_States that they change. The time is measured from the receipt of the
// first Change_Event, the moment the probe hands it to the State_Sync, until the last of the 50
// clients has received the update (its `message` event, after decompression). It includes the
// one-second grouping window, which starts at the first Change_Event (decisions.md item 12), the
// step (the reducers, the Layout and health recompute, storing, and the diff), the update sinks
// (the HallDataService, the Search_Service, the hub), and the sending to every client. The clients
// run in the same process as the backend, so their decompression competes with the backend for
// the event loop: the measured time is an upper bound of the delivery. The benchmark runs three
// rounds, each with other Hall_Items, and each round is held to the bound. Before the rounds, it
// delivers one update of one changed Hall_Item (one VM to fault) the same way and holds it to the
// bound too, since the bound applies to each update.
//
// The pre-check. The State_Sync applies a window in one synchronous step, so a step that takes
// hours holds the event loop, and with it the benchmark's own timers, for hours. Before each round,
// the benchmark therefore times the State_Sync's own window reduction (`applyChangeEventWindow`)
// and the diff of the round's first 1, 10, and 100 Change_Events on the current WorldState, which
// stays as it is. Where one prefix's step alone exceeds what the bound leaves after the one-second
// window, the round cannot meet the bound: it is recorded as failed with the lower bound "window +
// that step", the note gives the time that the round would take at that cost per Change_Event, and
// the round is not run end to end. Otherwise the round runs end to end as described above.
//
// 7.3 ("... THE State_Sync SHALL deliver each update that holds the changes of a full refresh ...
// within 30 seconds of the Rackwalk_Backend receiving the Inventory of that full refresh"). The
// table gives the time from the receipt of the first full read to the hub's publishing of its
// update at startup against this bound. No client is connected yet then, so the time leaves out
// the sending.
//
// Where the time goes. The table also gives, without a bound, the two parts of `recompute`, which
// every reducer step runs (`mapLayout` and `computeHealth`), timed on the WorldState after the
// first full refresh. The benchmark does not measure the compute scale of criteria 4 and 5.
import { once } from "node:events";
import { get as httpGet } from "node:http";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { gunzipSync, gzip } from "node:zlib";
import {
  type ChangeEvent,
  COMPUTE_KINDS,
  type DataHallId,
  type ItemKey,
  type LayoutAndState,
  layoutAndStatePath,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  type OpenDataHallsMessage,
  STATE_SYNC_PATH,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import WebSocket, { type RawData } from "ws";
import { layoutAndStateOf } from "../src/hall-data/hall-data-service.js";
import { computeHealth } from "../src/health/compute-health.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { diff, hallContentsOf } from "../src/sync/diff.js";
import { applyChangeEventWindow, CHANGE_EVENT_WINDOW_MS } from "../src/sync/state-sync.js";
import type { WorldState } from "../src/sync/world-state.js";
import { SCALE_TARGET } from "../test/support/fixture-extension.js";
import {
  CHANGED_ITEMS,
  CONNECTION,
  createScaleHall,
  ScaleChanges,
  type ScaleHall,
  WAIT_LIMIT_MS,
  waitFor,
  waitForFirstRefresh,
} from "./support/scale-hall.js";

// ---------------------------------------------------------------------------------------------
// The bounds and the setup
// ---------------------------------------------------------------------------------------------

/** Req 7.1: the Layout and state of a Data_Hall within the scale target within 8 seconds. */
const BOUND_7_1_MS = 8_000;
/** Req 7.2: each update of Change_Events to every client within 20 seconds of the first of them. */
const BOUND_7_2_MS = 20_000;
/** Req 7.3: each update of a full refresh within 30 seconds of the receipt of the full read. */
const BOUND_7_3_MS = 30_000;

/** Assumption 7: up to 50 Users are connected at the same time. */
const CLIENTS = 50;
/** The rounds of the 7.2 measurement, each with other Hall_Items. */
const ROUNDS = 3;
/** The prefixes of a round's Change_Events whose step the pre-check times (file header). */
const PRE_CHECK_PREFIXES = [1, 10, 100] as const;

const gzipAsync = promisify(gzip);

// ---------------------------------------------------------------------------------------------
// HTTP and WebSocket clients
// ---------------------------------------------------------------------------------------------

interface TimedResponse {
  /** From writing the request to the last byte of the response. */
  readonly ms: number;
  readonly status: number;
  readonly contentEncoding: string | undefined;
  readonly body: Buffer;
}

/** A GET over real HTTP with the Session cookie, timed, that keeps the body as sent. */
function timedGet(url: string, acceptEncoding: string, cookie: string): Promise<TimedResponse> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const request = httpGet(
      url,
      { headers: { "accept-encoding": acceptEncoding, cookie }, agent: false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          const ms = performance.now() - start;
          const encoding = response.headers["content-encoding"];
          resolve({
            ms,
            status: response.statusCode ?? 0,
            contentEncoding: typeof encoding === "string" ? encoding : undefined,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    request.on("error", reject);
  });
}

/** One received message: when it arrived and what it held. */
interface Receipt {
  readonly at: number;
  readonly data: RawData;
}

interface Client {
  readonly socket: WebSocket;
  readonly received: Receipt[];
}

function textOf(data: RawData): string {
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.from(data).toString("utf8");
}

// ---------------------------------------------------------------------------------------------
// The scale check
// ---------------------------------------------------------------------------------------------

interface HallScale {
  readonly hosts: number;
  readonly vms: number;
  readonly extensionEquipment: number;
  readonly entitiesWithoutEquipment: number;
  readonly components: number;
  readonly links: number;
  readonly memberships: number;
  readonly racks: number;
  readonly rows: number;
}

function scaleOf(state: WorldState, id: DataHallId): HallScale {
  const contents = hallContentsOf(state, id);
  if (contents === undefined) {
    throw new Error(`expected the Data_Hall ${id}`);
  }
  let hosts = 0;
  let vms = 0;
  let memberships = 0;
  for (const entity of contents.entities.values()) {
    if (entity.kind === COMPUTE_KINDS.host) {
      hosts += 1;
    } else if (entity.kind === COMPUTE_KINDS.vm) {
      vms += 1;
    }
    memberships += entity.groupEntities?.length ?? 0;
  }
  for (const item of [...contents.components.values(), ...contents.links.values()]) {
    memberships += item.groupEntities?.length ?? 0;
  }
  return {
    hosts,
    vms,
    extensionEquipment: contents.placements.size - hosts - vms,
    entitiesWithoutEquipment: contents.entities.size - contents.placements.size,
    components: contents.components.size,
    links: contents.links.size,
    memberships,
    racks: contents.racks.size,
    rows: contents.rows.size,
  };
}

// ---------------------------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------------------------

interface Row {
  readonly measurement: string;
  readonly ms: number;
  /** The bound that the time is held to; absent for a part of a measured time. */
  readonly bound?: number;
}

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function formatRows(rows: readonly Row[]): string {
  const width = Math.max(...rows.map(({ measurement }) => measurement.length));
  const header = `${"Measurement".padEnd(width)}  ${"Time (ms)".padStart(10)}  ${"Bound (ms)".padStart(10)}  Result`;
  const lines = rows.map(({ measurement, ms, bound }) => {
    const result = bound === undefined ? "" : ms <= bound ? "pass" : "FAIL";
    return `${measurement.padEnd(width)}  ${integer.format(ms).padStart(10)}  ${(bound === undefined ? "" : integer.format(bound)).padStart(10)}  ${result}`;
  });
  return [header, "-".repeat(header.length), ...lines].join("\n");
}

function machine(): string {
  const cpu = cpus();
  return (
    `${cpu[0]?.model.trim() ?? "unknown CPU"}, ${cpu.length} logical CPUs, ` +
    `${Math.round(totalmem() / 2 ** 30)} GB RAM, ${platform()} ${release()} ${arch()}, Node ${process.version}`
  );
}

function megabytes(bytes: number): string {
  return `${(bytes / 2 ** 20).toFixed(1)} MB`;
}

const benchStart = performance.now();

/** One line of progress, since the whole run takes minutes. */
function progress(step: string): void {
  console.log(`[bench +${integer.format(performance.now() - benchStart)} ms] ${step}`);
}

// ---------------------------------------------------------------------------------------------
// The benchmark
// ---------------------------------------------------------------------------------------------

describe("Requirement 7: backend performance at the scale target", () => {
  it("serves the Layout and state within 8 s (7.1), delivers a 1,000-item update to 50 clients within 20 s (7.2), and applies the first full refresh within 30 s (7.3)", async () => {
    const rows: Row[] = [];
    const notes: string[] = [];
    const clients: Client[] = [];
    let hall: ScaleHall | undefined;
    let reported = false;
    /** Prints the table once: at the end, or with what was measured where a step failed. */
    const report = (): void => {
      if (reported) {
        return;
      }
      reported = true;
      console.log(
        [
          "",
          "Requirement 7 benchmark",
          `Machine: ${machine()}`,
          ...notes,
          "",
          rows.length > 0 ? formatRows(rows) : "(nothing was measured)",
          "",
        ].join("\n"),
      );
    };

    try {
      progress("creating the backend (the Simulated_Adapter generates the world)");
      hall = await createScaleHall();
      const { backend, probe, problems } = hall;
      const { hub, hallData, sync } = backend;

      // Instrumentation: when the hub publishes each update, and which open messages it applied.
      const publishes: { readonly start: number; readonly end: number }[] = [];
      const publish = hub.publish.bind(hub);
      hub.publish = (update: StateSyncUpdate) => {
        const start = performance.now();
        publish(update);
        publishes.push({ start, end: performance.now() });
      };
      let opened = 0;
      const setOpenDataHalls = hub.setOpenDataHalls.bind(hub);
      hub.setOpenDataHalls = (client, dataHalls) => {
        const applied = setOpenDataHalls(client, dataHalls);
        if (applied) {
          opened += 1;
        }
        return applied;
      };

      // --- Startup: the first full refresh at the scale target ----------------------------------
      progress("starting the backend; waiting for the first full refresh");
      const startedAt = performance.now();
      const { url, port } = await backend.start();
      await waitForFirstRefresh(backend);
      const refreshMs = performance.now() - startedAt;
      progress(`first full refresh applied after ${integer.format(refreshMs)} ms`);
      // The hall data routes sit behind the access gate: the 7.1 requests carry the Session cookie
      // of an Administrator, signed in through the sign-in routes after the measured startup.
      const { cookie } = await hall.signIn("Administrator");
      // The update of the first full refresh, which no client receives yet.
      const refreshPublished = publishes[0];
      const refreshToHubMs =
        refreshPublished === undefined || probe.rawAt === undefined
          ? Number.NaN
          : refreshPublished.start - probe.rawAt;
      publishes.length = 0;
      const raw = probe.raw;
      if (raw === undefined) {
        throw new Error("expected the probe to record the full read");
      }
      const list = hallData.dataHallList();
      expect(list.dataHalls).toHaveLength(1);
      const hallId = list.dataHalls[0]?.id as DataHallId;
      const startState = sync.state(CONNECTION) as WorldState;
      const scale = scaleOf(startState, hallId);
      expect(scale).toMatchObject({
        hosts: SCALE_TARGET.hosts,
        vms: SCALE_TARGET.vms,
        extensionEquipment: SCALE_TARGET.extensionEquipment,
        entitiesWithoutEquipment: SCALE_TARGET.entitiesWithoutEquipment,
        components: SCALE_TARGET.components,
        links: SCALE_TARGET.links,
        memberships: SCALE_TARGET.memberships,
      });
      notes.push(
        `Data_Hall ${hallId}: ${integer.format(scale.hosts)} Hosts, ${integer.format(scale.vms)} VMs, ` +
          `${integer.format(scale.extensionEquipment)} Extension Equipment items, ` +
          `${integer.format(scale.entitiesWithoutEquipment)} Extension entities without Equipment, ` +
          `${integer.format(scale.components)} Components, ${integer.format(scale.links)} Links, ` +
          `${integer.format(scale.memberships)} memberships, in ${integer.format(scale.racks)} Racks ` +
          `and ${integer.format(scale.rows)} Rows`,
        `Startup: the first full refresh was applied ${integer.format(refreshMs)} ms after start (not bounded by Requirement 7)`,
      );

      // --- 7.1: the Layout and state over HTTP -------------------------------------------------
      const hallUrl = `${url}${layoutAndStatePath(hallId)}`;
      const checkResponse = (response: TimedResponse, what: string): LayoutAndState => {
        expect(response.status, what).toBe(200);
        expect(response.contentEncoding, what).toBe("gzip");
        const parsed = JSON.parse(gunzipSync(response.body).toString("utf8")) as LayoutAndState;
        expect(parsed.dataHall.id, what).toBe(hallId);
        return parsed;
      };
      progress("7.1: requesting the Layout and state");
      const first = await timedGet(hallUrl, "gzip", cookie);
      const memoized = await timedGet(hallUrl, "gzip", cookie);
      progress(
        `7.1: first request ${integer.format(first.ms)} ms, memoized ${integer.format(memoized.ms)} ms`,
      );
      const firstParsed = checkResponse(first, "first request");
      checkResponse(memoized, "memoized request");
      expect(memoized.body.equals(first.body), "the memoized copy is the first build").toBe(true);
      expect(firstParsed.entities.length + firstParsed.components.length).toBe(
        SCALE_TARGET.hosts +
          SCALE_TARGET.vms +
          SCALE_TARGET.extensionEquipment +
          SCALE_TARGET.entitiesWithoutEquipment +
          SCALE_TARGET.components,
      );

      // The parts of the first request, in-process on the same WorldState.
      const assembleStart = performance.now();
      const assembled = layoutAndStateOf(startState, hallId);
      const assembleMs = performance.now() - assembleStart;
      const serializeStart = performance.now();
      const json = Buffer.from(JSON.stringify(assembled), "utf8");
      const serializeMs = performance.now() - serializeStart;
      const gzipStart = performance.now();
      const compressed = await gzipAsync(json);
      const gzipMs = performance.now() - gzipStart;
      notes.push(
        `Layout-and-state response: ${megabytes(json.length)} of JSON, ${megabytes(first.body.length)} gzip on the wire (in-process gzip ${megabytes(compressed.length)})`,
      );

      rows.push(
        {
          measurement: "7.1 first request after startup (assemble, serialize, gzip, transfer)",
          ms: first.ms,
          bound: BOUND_7_1_MS,
        },
        { measurement: "    part: assemble (layoutAndStateOf), in-process", ms: assembleMs },
        { measurement: "    part: serialize (JSON.stringify), in-process", ms: serializeMs },
        { measurement: "    part: gzip (zlib.gzip, thread pool), in-process", ms: gzipMs },
        {
          measurement: "7.1 second request (memoized gzip copy)",
          ms: memoized.ms,
          bound: BOUND_7_1_MS,
        },
      );

      // --- 7.2: 50 clients with the Data_Hall open ----------------------------------------------
      const socketUrl = `ws://127.0.0.1:${port}${STATE_SYNC_PATH}`;
      const open: OpenDataHallsMessage = {
        type: OPEN_DATA_HALLS_MESSAGE_TYPE,
        dataHalls: [hallId],
      };
      for (let index = 0; index < CLIENTS; index += 1) {
        // Each client is its own User: a Member signed in through the sign-in routes, whose socket
        // sends the Session cookie and the Rackwalk origin (access-and-audit design choice 4).
        const user = await hall.signIn("Member");
        const socket = new WebSocket(socketUrl, { headers: user.headers });
        const client: Client = { socket, received: [] };
        socket.on("message", (data) => {
          client.received.push({ at: performance.now(), data });
        });
        await once(socket, "open");
        socket.send(JSON.stringify(open));
        clients.push(client);
      }
      await waitFor(() => opened >= CLIENTS, 60_000, "the hub to apply every open message");
      // Each client receives the acknowledgement of its open message, which is not an update.
      await waitFor(
        () => clients.every(({ received }) => received.length >= 1),
        60_000,
        "every client to receive the acknowledgement of its open message",
      );
      for (const client of clients) {
        client.received.length = 0;
      }
      expect(hub.clientCount).toBe(CLIENTS);
      expect(probe.subscribers).toBe(1);

      const changes = new ScaleChanges(raw);

      /**
       * Delivers the Change_Events at once and measures the update end to end (file header, 7.2):
       * from the receipt of the first Change_Event to the last client's receipt of the update.
       */
      const deliverEndToEnd = async (label: string, events: readonly ChangeEvent[]) => {
        for (const client of clients) {
          client.received.length = 0;
        }
        publishes.length = 0;
        progress(`${label}: delivering ${events.length} Change_Event(s)`);
        const receivedAt = performance.now();
        probe.deliver(events);
        await waitFor(
          () => clients.every(({ received }) => received.length > 0),
          WAIT_LIMIT_MS,
          `the update of ${label} at every client`,
        );
        const arrivals = clients.map(({ received }) => received[0]?.at ?? Number.NaN);
        const lastArrival = Math.max(...arrivals);
        const firstArrival = Math.min(...arrivals);
        progress(
          `${label}: the last client received the update ${integer.format(lastArrival - receivedAt)} ms after the first Change_Event`,
        );
        const published = publishes[0];
        expect(publishes, "exactly one update was published").toHaveLength(1);
        if (published === undefined) {
          throw new Error("expected the hub to publish the update");
        }

        // Every client received the same message: the projection of the one update.
        const messages = clients.map(({ received }) => textOf((received[0] as Receipt).data));
        const message = messages[0] as string;
        expect(messages.every((text) => text === message)).toBe(true);
        const update = JSON.parse(message) as StateSyncUpdate;
        const changed = new Set<ItemKey>();
        let healthChanges = 0;
        let criticalParts = 0;
        for (const part of update.parts) {
          if (part.kind === "critical-equipment") {
            criticalParts += 1;
          } else if (part.kind === "hall" && part.dataHall === hallId) {
            for (const change of part.changes) {
              if (change.change === "entity") {
                changed.add(change.entity.key);
              } else if (change.change === "component") {
                changed.add(change.component.key);
              } else if (change.change === "link") {
                changed.add(change.link.key);
              } else if (change.change.endsWith("-health")) {
                healthChanges += 1;
              }
            }
          }
        }
        for (const { key } of events) {
          expect(changed.has(key), `the update holds ${key}`).toBe(true);
        }
        notes.push(
          `${label}: the update holds ${integer.format(changed.size)} changed Hall_Items, ` +
            `${integer.format(healthChanges)} Health_State changes, and ${integer.format(criticalParts)} ` +
            `critical-equipment parts, ${megabytes(Buffer.byteLength(message))} of JSON per client`,
        );
        rows.push(
          {
            measurement: `${label}: receipt of the first Change_Event to the last of ${CLIENTS} clients`,
            ms: lastArrival - receivedAt,
            bound: BOUND_7_2_MS,
          },
          {
            measurement: "    part: 1 s grouping window and the step, to the hub",
            ms: published.start - receivedAt,
          },
          {
            measurement: "    part: the hub projects, serializes, and queues for every client",
            ms: published.end - published.start,
          },
          { measurement: "    part: hub to the first client", ms: firstArrival - published.start },
          { measurement: "    part: hub to the last client", ms: lastArrival - published.start },
        );
      };

      /**
       * The pre-check of a 1,000-item round (file header, "The pre-check"): the State_Sync's window
       * reduction (`applyChangeEventWindow`) and the diff of the first 1, 10, and 100 Change_Events
       * on the current WorldState, which it leaves as it is. Gives the first prefix whose step
       * alone leaves no time of the bound after the grouping window, or undefined where none does.
       */
      const preCheck = (events: readonly ChangeEvent[]) => {
        const budget = BOUND_7_2_MS - CHANGE_EVENT_WINDOW_MS;
        for (const count of PRE_CHECK_PREFIXES) {
          const current = sync.state(CONNECTION) as WorldState;
          const receivedAt = Date.now();
          const batch = events.slice(0, count).map((event) => ({ event, receivedAt }));
          const start = performance.now();
          const next = applyChangeEventWindow(current, batch, (error) => {
            throw error;
          });
          diff(current, next);
          const ms = performance.now() - start;
          progress(
            `pre-check: the step of the first ${count} Change_Event(s) takes ${integer.format(ms)} ms`,
          );
          if (ms > budget) {
            return { count, ms };
          }
        }
        return undefined;
      };

      // Where the step's time goes: the two parts of `recompute`, which every reducer runs.
      progress("profiling recompute on the current WorldState");
      const declarations = startState.settings.registry.declarations;
      const mapStart = performance.now();
      const mapped = mapLayout({
        inventory: startState.inventory,
        layoutDefinitions: startState.settings.layoutDefinitions,
        previousLayout: startState.layout,
        options: startState.settings.layoutOptions,
        declarations,
        hostsAbsent: startState.hostsAbsent,
      });
      const mapMs = performance.now() - mapStart;
      const healthStart = performance.now();
      computeHealth({
        inventory: startState.inventory,
        layout: mapped.layout,
        configuredRules: startState.settings.configuredRules,
        declarations,
        now: Date.now(),
        refreshIntervalMs: startState.connectionStatus.refreshInterval,
      });
      const healthMs = performance.now() - healthStart;
      rows.push(
        {
          measurement: "7.3 startup full refresh: receipt of the full read to the hub (no client)",
          ms: refreshToHubMs,
          bound: BOUND_7_3_MS,
        },
        { measurement: "7.2 profile: recompute part mapLayout (Layout_Mapper)", ms: mapMs },
        {
          measurement: "7.2 profile: recompute part computeHealth (Health_Aggregator)",
          ms: healthMs,
        },
      );

      // One update of one changed Hall_Item, end to end. It also changes the Data_Hall for the last
      // 7.1 request.
      await deliverEndToEnd("7.2 update of 1 Hall_Item", [changes.singleVmFault()]);

      for (let round = 0; round < ROUNDS; round += 1) {
        const label = `7.2 round ${round + 1} (${integer.format(CHANGED_ITEMS)} Hall_Items)`;
        const events = changes.round(round);
        expect(new Set(events.map(({ key }) => key)).size).toBe(CHANGED_ITEMS);
        const tripped = preCheck(events);
        if (tripped === undefined) {
          await deliverEndToEnd(label, events);
          continue;
        }
        // The step of a prefix alone exceeds what the bound leaves after the window, so the
        // round cannot meet the bound. Run end to end, it would hold the event loop for about
        // `estimate` ms, so it is recorded with its lower bound instead.
        const estimate = CHANGE_EVENT_WINDOW_MS + (tripped.ms / tripped.count) * CHANGED_ITEMS;
        rows.push({
          measurement: `${label}: lower bound, window + step of the first ${tripped.count} (not run end to end)`,
          ms: CHANGE_EVENT_WINDOW_MS + tripped.ms,
          bound: BOUND_7_2_MS,
        });
        notes.push(
          `${label}: not delivered end to end; the step of its first ${tripped.count} Change_Event(s) ` +
            `took ${integer.format(tripped.ms)} ms (${integer.format(tripped.ms / tripped.count)} ms ` +
            `each); at that cost per Change_Event the update would reach the clients after about ` +
            `${integer.format(estimate)} ms`,
        );
      }

      // --- 7.1 again: the first request after the updates changed the Data_Hall -----------------
      const afterChange = await timedGet(hallUrl, "gzip", cookie);
      checkResponse(afterChange, "first request after the updates");
      expect(afterChange.body.equals(first.body)).toBe(false);
      rows.push({
        measurement: "7.1 first request after the 7.2 updates (rebuild)",
        ms: afterChange.ms,
        bound: BOUND_7_1_MS,
      });

      const memory = process.memoryUsage();
      notes.push(
        `Memory at the end: ${megabytes(memory.rss)} RSS, ${megabytes(memory.heapUsed)} heap used`,
      );
      report();

      expect(problems, "no component recorded a problem").toEqual([]);
      const exceeded = rows.filter(({ ms, bound }) => bound !== undefined && ms > bound);
      expect(
        exceeded.map(
          ({ measurement, ms, bound }) => `${measurement}: ${integer.format(ms)} ms > ${bound} ms`,
        ),
        "every measured time is within its bound",
      ).toEqual([]);
    } finally {
      report();
      for (const { socket } of clients) {
        socket.terminate();
      }
      await hall?.dispose();
    }
  });
});
