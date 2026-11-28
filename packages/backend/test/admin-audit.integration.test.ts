// Audit logging of administration changes on a started backend (administration tasks.md, task
// 12.5; Req 4.1, 4.2).
//
// The whole backend runs in-process through `createBackend` over plain HTTP on a temporary SQLite
// file, with the Compute_Extension and the fixture Extension enabled, on fake time, so no
// scheduled refresh runs between two checks. An Administrator signs in through the sign-in routes
// and makes every change over the admin routes: create, change, and delete a Cloud_Connection, and
// apply a Layout_Definition and a Topology_Definition.
//
// - Req 4.1: the audit output takes a snapshot of every SQLite table, read over a second
//   connection to the file, and of the Inventory and the State_Sync, at the moment it receives
//   each Accepted Audit_Entry. Each snapshot equals the one taken before the request, and the
//   stores differ once the request was answered, so the entry was written before any store write.
// - Req 4.2: with the MemoryAuditOutput rejecting the next write, each change is a 503 with the
//   fixed message, the output holds no new line, and every table, every Cloud_Connection, the
//   Inventory, and the uploads that wait to be applied stay as before: once the output accepts
//   writes again, the same upload tokens apply.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnectionId } from "@rackwalk/contract";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUDIT_UNAVAILABLE_MESSAGE,
  type ConnectionSaved,
} from "../src/administration/administration-service.js";
import { ADMIN_ROUTES } from "../src/administration/routes.js";
import { type Backend, createBackend } from "../src/backend.js";
import { startupFaultReport } from "../src/config/validate-config.js";
import { computeExtension } from "../src/extensions/compute.js";
import { withAccessAndAudit } from "./support/access-config.js";
import { FakeIdentityProvider } from "./support/fake-identity-provider.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  fixtureExtension,
} from "./support/fixture-extension.js";
import { MemoryAuditOutput } from "./support/memory-audit-output.js";
import { expectedOriginOf, type SignedInUser, signIn } from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-28T09:00:00Z. */
const START = Date.UTC(2026, 10, 28, 9, 0, 0);
const KEY_VARIABLE = "RACKWALK_CREDENTIAL_KEY";
const CREDENTIAL_KEY = Buffer.alloc(32, 7).toString("base64");

const CONFIG = withAccessAndAudit({
  extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
  storage: { credentialKey: { secretRef: { env: KEY_VARIABLE } } },
  cloudConnections: [],
});

const SIMULATED = {
  seed: 1_205,
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 2,
};

/** The event types whose Accepted Audit_Entry comes before a change (Req 4.1). */
const ACCEPTED_TYPES = new Set([
  "cloud-connection-created",
  "cloud-connection-changed",
  "cloud-connection-deleted",
  "layout-definition-applied",
  "topology-definition-applied",
]);

/** Everything that a change may write: every SQLite table and the in-memory state. */
interface Snapshot {
  readonly tables: Record<string, string[]>;
  readonly memory: unknown;
}

/** An Accepted Audit_Entry with the snapshot taken when the output received it. */
interface Probed {
  readonly entry: Record<string, unknown>;
  readonly snapshot: Snapshot;
}

/** A MemoryAuditOutput that takes a snapshot when it receives an Accepted admin Audit_Entry. */
class ProbedAuditOutput extends MemoryAuditOutput {
  snapshot: (() => Snapshot) | undefined;
  readonly probed: Probed[] = [];

  override async append(line: string): Promise<void> {
    const entry = JSON.parse(line) as Record<string, unknown>;
    if (this.snapshot !== undefined && ACCEPTED_TYPES.has(String(entry.eventType))) {
      this.probed.push({ entry, snapshot: this.snapshot() });
    }
    return super.append(line);
  }
}

interface Harness {
  readonly backend: Backend;
  readonly output: ProbedAuditOutput;
  readonly admin: SignedInUser;
  readonly url: string;
  snapshot(): Snapshot;
}

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

/** Every row of every table of the SQLite file, each row as JSON with blobs in hex, sorted. */
function readTables(reader: Database.Database): Record<string, string[]> {
  const names = reader
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  const tables: Record<string, string[]> = {};
  for (const { name } of names) {
    const rows = reader.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
    tables[name] = rows
      .map((row) =>
        JSON.stringify(row, (_key, value: unknown) =>
          Buffer.isBuffer(value) ? `hex:${value.toString("hex")}` : value,
        ),
      )
      .sort();
  }
  return tables;
}

/** The Cloud_Connections, the Inventory, and the State_Sync of every Cloud_Connection. */
function readMemory(backend: Backend): unknown {
  return structuredClone({
    views: backend.administration.connections(),
    registered: [...backend.inventory.connections].map(([id, runtime]) => ({
      id,
      connection: runtime.connection,
    })),
    worlds: backend.sync.connectionIds.map((id) => {
      const state = backend.sync.state(id);
      return {
        id,
        name: state?.connectionName,
        inventory: state?.inventory,
        layout: state?.layout,
        layoutDefinitions: state?.settings.layoutDefinitions,
      };
    }),
  });
}

async function startHarness(): Promise<Harness> {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-admin-audit-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const sqlitePath = join(directory, "rackwalk.sqlite");
  const { time, ticker } = fakeAdapterRuntime(START);
  const identityProvider = new FakeIdentityProvider();
  const output = new ProbedAuditOutput();
  const result = await createBackend(CONFIG, [computeExtension, fixtureExtension], time, {
    plainHttpForTests: true,
    identityProvider,
    auditOutput: output,
    sqlitePath,
    timers: time,
    ticker,
    env: { [KEY_VARIABLE]: CREDENTIAL_KEY },
    listen: { host: "127.0.0.1", port: 0 },
    onProblem: () => {},
  });
  if (!result.ok) throw new Error(startupFaultReport(result.faults));
  const { backend } = result;
  cleanups.push(() => backend.stop());
  const { url } = await backend.start();
  const reader = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  cleanups.push(() => {
    reader.close();
  });
  const admin = await signIn(
    { url, origin: expectedOriginOf(backend) },
    identityProvider,
    "Administrator",
  );
  const snapshot = (): Snapshot => ({ tables: readTables(reader), memory: readMemory(backend) });
  output.snapshot = snapshot;
  return { backend, output, admin, url, snapshot };
}

/** A request of the Administrator to an admin route; the path parameters are filled in. */
async function request(
  h: Harness,
  method: string,
  route: string,
  params: Record<string, string>,
  body?: { json: unknown } | { file: string },
): Promise<Response> {
  const path = route.replace(/:(\w+)/g, (_, name: string) =>
    encodeURIComponent(params[name] ?? ""),
  );
  const headers: Record<string, string> = { ...h.admin.headers };
  let payload: string | undefined;
  if (body !== undefined && "json" in body) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body.json);
  } else if (body !== undefined) {
    headers["content-type"] = "text/plain";
    payload = body.file;
  }
  return fetch(`${h.url}${path}`, {
    method,
    headers,
    ...(payload === undefined ? {} : { body: payload }),
  });
}

async function expectStatus(response: Response, status: number): Promise<unknown> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return text === "" ? undefined : (JSON.parse(text) as unknown);
}

/** Creates a saved Simulated_Adapter Cloud_Connection and waits for its first refresh. */
async function create(h: Harness, name: string): Promise<{ id: ConnectionId; region: string }> {
  const response = await request(
    h,
    "POST",
    ADMIN_ROUTES.connections,
    {},
    {
      json: {
        adapterType: "simulated",
        name,
        simulated: SIMULATED,
        credentials: { token: "secret-one" },
      },
    },
  );
  const saved = (await expectStatus(response, 201)) as ConnectionSaved;
  await h.backend.administration.idle();
  const id = saved.connection.id;
  const region = h.backend.sync.state(id)?.layout.dataHalls[0]?.regionName;
  if (region === undefined) throw new Error("the saved Cloud_Connection has no Data_Hall");
  return { id, region };
}

/** The exported Layout_Definition file of the Data_Hall, which uploads as a valid file. */
async function layoutFile(h: Harness, id: ConnectionId, region: string): Promise<string> {
  const response = await request(h, "GET", ADMIN_ROUTES.layoutExport, {
    connectionId: id,
    regionName: region,
  });
  expect(response.status).toBe(200);
  return response.text();
}

/** A Topology_Definition file that adds one fixture appliance to the Data_Hall. */
function topologyFile(id: ConnectionId, region: string, appliance: string): string {
  return JSON.stringify({
    connectionId: id,
    regionName: region,
    entities: [
      {
        kind: FIXTURE_KINDS.appliance,
        id: appliance,
        name: `Appliance ${appliance}`,
        region,
        availabilityZone: "none",
        fields: { serial: `SN-${appliance}` },
      },
    ],
    components: [],
    links: [],
    memberships: [],
  });
}

/** Uploads a file and returns the token of the valid upload. */
async function upload(h: Harness, route: string, file: string): Promise<string> {
  const result = (await expectStatus(await request(h, "POST", route, {}, { file }), 200)) as {
    valid: boolean;
    token?: string;
    errors?: unknown;
  };
  expect(result.valid, JSON.stringify(result.errors)).toBe(true);
  return result.token as string;
}

/** The one Accepted entry of `eventType` with its snapshot, removed from the probed entries. */
function takeProbed(output: ProbedAuditOutput, eventType: string): Probed {
  const index = output.probed.findIndex(({ entry }) => entry.eventType === eventType);
  expect(index, `no ${eventType} entry`).toBeGreaterThanOrEqual(0);
  const [probed] = output.probed.splice(index, 1);
  expect(output.probed).toStrictEqual([]);
  return probed as Probed;
}

describe("administration Audit_Entries on a started backend (Req 4.1, 4.2)", () => {
  it("writes each change's Accepted Audit_Entry before any store write", async () => {
    const h = await startHarness();

    // Create.
    let before = h.snapshot();
    const { id, region } = await create(h, "Saved lab");
    const created = takeProbed(h.output, "cloud-connection-created");
    expect(created.entry).toMatchObject({
      action: "create-cloud-connection",
      outcome: "Accepted",
      role: "Administrator",
      target: { type: "cloud-connection", id, name: "Saved lab" },
    });
    expect(created.snapshot).toStrictEqual(before);
    let after = h.snapshot();
    expect(after.tables.saved_connection).toHaveLength(1);
    expect(after.tables.saved_credential).toHaveLength(1);
    expect(after.tables.used_connection_id).toHaveLength(1);

    // Change.
    before = after;
    await expectStatus(
      await request(
        h,
        "PUT",
        ADMIN_ROUTES.connection,
        { connectionId: id },
        {
          json: {
            adapterType: "simulated",
            name: "Renamed lab",
            credentials: { token: "secret-two" },
          },
        },
      ),
      200,
    );
    await h.backend.administration.idle();
    const changed = takeProbed(h.output, "cloud-connection-changed");
    expect(changed.entry).toMatchObject({
      action: "change-cloud-connection",
      outcome: "Accepted",
      target: { type: "cloud-connection", id, name: "Saved lab" },
    });
    expect(changed.snapshot).toStrictEqual(before);
    after = h.snapshot();
    expect(after.tables.saved_connection).not.toStrictEqual(before.tables.saved_connection);
    expect(after.tables.saved_credential).not.toStrictEqual(before.tables.saved_credential);

    // Apply a Layout_Definition.
    const layoutToken = await upload(h, ADMIN_ROUTES.layoutUpload, await layoutFile(h, id, region));
    before = h.snapshot();
    expect(before.tables.applied_layout_definition).toStrictEqual([]);
    await expectStatus(
      await request(h, "POST", ADMIN_ROUTES.layoutApply, { token: layoutToken }),
      204,
    );
    const layoutApplied = takeProbed(h.output, "layout-definition-applied");
    expect(layoutApplied.entry).toMatchObject({
      action: "apply-layout-definition",
      outcome: "Accepted",
      target: { type: "data-hall", connectionId: id, regionName: region },
    });
    expect(layoutApplied.snapshot).toStrictEqual(before);
    after = h.snapshot();
    expect(after.tables.applied_layout_definition).toHaveLength(1);

    // Apply a Topology_Definition.
    const topologyToken = await upload(
      h,
      ADMIN_ROUTES.topologyUpload,
      topologyFile(id, region, "ap-audit-1"),
    );
    before = h.snapshot();
    expect(before.tables.applied_topology_definition).toStrictEqual([]);
    await expectStatus(
      await request(h, "POST", ADMIN_ROUTES.topologyApply, { token: topologyToken }),
      204,
    );
    await h.backend.administration.idle();
    const topologyApplied = takeProbed(h.output, "topology-definition-applied");
    expect(topologyApplied.entry).toMatchObject({
      action: "apply-topology-definition",
      outcome: "Accepted",
      target: { type: "data-hall", connectionId: id, regionName: region },
    });
    expect(topologyApplied.snapshot).toStrictEqual(before);
    after = h.snapshot();
    expect(after.tables.applied_topology_definition).toHaveLength(1);
    expect(after.memory).not.toStrictEqual(before.memory);

    // Delete.
    before = after;
    await expectStatus(
      await request(h, "DELETE", ADMIN_ROUTES.connection, { connectionId: id }),
      204,
    );
    const deleted = takeProbed(h.output, "cloud-connection-deleted");
    expect(deleted.entry).toMatchObject({
      action: "delete-cloud-connection",
      outcome: "Accepted",
      target: { type: "cloud-connection", id, name: "Renamed lab" },
    });
    expect(deleted.snapshot).toStrictEqual(before);
    after = h.snapshot();
    expect(after.tables.saved_connection).toStrictEqual([]);
    expect(after.tables.applied_layout_definition).toStrictEqual([]);
    expect(after.tables.applied_topology_definition).toStrictEqual([]);
    expect(h.backend.sync.state(id)).toBeUndefined();

    // No change failed after its Accepted entry.
    const failedEntries = h.output.entries.filter((entry) =>
      String((entry as { eventType: string }).eventType).endsWith("-failed"),
    );
    expect(failedEntries).toStrictEqual([]);
  });

  it("rejects each change with a 503 and changes nothing while the audit output rejects", async () => {
    const h = await startHarness();
    h.output.snapshot = undefined;

    // A saved Cloud_Connection with a credential, a Layout_Definition and a Topology_Definition
    // in effect, and one valid upload of each kind waiting to be applied.
    const { id, region } = await create(h, "Saved lab");
    const layout = await layoutFile(h, id, region);
    await expectStatus(
      await request(h, "POST", ADMIN_ROUTES.layoutApply, {
        token: await upload(h, ADMIN_ROUTES.layoutUpload, layout),
      }),
      204,
    );
    await expectStatus(
      await request(h, "POST", ADMIN_ROUTES.topologyApply, {
        token: await upload(h, ADMIN_ROUTES.topologyUpload, topologyFile(id, region, "ap-1")),
      }),
      204,
    );
    await h.backend.administration.idle();
    const layoutToken = await upload(h, ADMIN_ROUTES.layoutUpload, layout);
    const topologyToken = await upload(
      h,
      ADMIN_ROUTES.topologyUpload,
      topologyFile(id, region, "ap-2"),
    );

    const before = h.snapshot();
    expect(before.tables.saved_connection).toHaveLength(1);
    expect(before.tables.saved_credential).toHaveLength(1);
    expect(before.tables.applied_layout_definition).toHaveLength(1);
    expect(before.tables.applied_topology_definition).toHaveLength(1);
    expect(before.tables.stored_layout?.length).toBeGreaterThan(0);

    const changes: [string, () => Promise<Response>][] = [
      [
        "create",
        () =>
          request(
            h,
            "POST",
            ADMIN_ROUTES.connections,
            {},
            {
              json: {
                adapterType: "simulated",
                name: "Other lab",
                simulated: SIMULATED,
                credentials: { token: "secret-three" },
              },
            },
          ),
      ],
      [
        "change",
        () =>
          request(
            h,
            "PUT",
            ADMIN_ROUTES.connection,
            { connectionId: id },
            {
              json: {
                adapterType: "simulated",
                name: "Renamed",
                credentials: { token: "secret-4" },
              },
            },
          ),
      ],
      ["delete", () => request(h, "DELETE", ADMIN_ROUTES.connection, { connectionId: id })],
      ["layout apply", () => request(h, "POST", ADMIN_ROUTES.layoutApply, { token: layoutToken })],
      [
        "topology apply",
        () => request(h, "POST", ADMIN_ROUTES.topologyApply, { token: topologyToken }),
      ],
    ];

    for (const [name, change] of changes) {
      const lines = h.output.lines.length;
      const attempts = h.output.attempts;
      h.output.rejectNextWrites(1);
      const body = await expectStatus(await change(), 503);
      await h.backend.administration.idle();
      expect(body, name).toMatchObject({
        kind: "audit-unavailable",
        message: AUDIT_UNAVAILABLE_MESSAGE,
      });
      expect(h.output.attempts, name).toBe(attempts + 1);
      expect(h.output.lines.length, name).toBe(lines);
      expect(h.snapshot(), name).toStrictEqual(before);
    }

    // The uploads still wait to be applied: with the output accepting again, both tokens apply.
    h.output.acceptWrites();
    await expectStatus(
      await request(h, "POST", ADMIN_ROUTES.layoutApply, { token: layoutToken }),
      204,
    );
    await expectStatus(
      await request(h, "POST", ADMIN_ROUTES.topologyApply, { token: topologyToken }),
      204,
    );
  });
});
