import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnectionId, LayoutDefinition, TopologyDefinitionFile } from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import type { SessionKey } from "../auth/session-store.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import {
  type Definition,
  DefinitionStore,
  MAX_UPLOADS_PER_KIND,
  UPLOAD_TIME_TO_LIVE_MS,
} from "./definition-store.js";

const CONN = "conn-a" as ConnectionId;
const OTHER_CONN = "conn-b" as ConnectionId;
const ALICE = "session-alice" as SessionKey;
const BOB = "session-bob" as SessionKey;

function layout(regionName: string, connectionId = CONN, rackCount = 0): Definition {
  const definition: LayoutDefinition = {
    connectionId,
    regionName,
    rows: [{ position: 1, availabilityZone: null }],
    racks: Array.from({ length: rackCount }, (_, index) => ({
      rowPosition: 1,
      position: index + 1,
      rackKind: "vm-rack",
    })),
    entries: [],
  } as unknown as LayoutDefinition;
  return { kind: "layout", definition };
}

function topology(regionName: string, connectionId = CONN): Definition {
  const definition = {
    connectionId,
    regionName,
    entities: [{ kind: "switch", id: `sw-${regionName}`, name: "Switch 1", region: regionName }],
    components: [],
    links: [],
    memberships: [],
  } as unknown as TopologyDefinitionFile;
  return { kind: "topology", definition };
}

let storages: SqliteStorage[] = [];
let directories: string[] = [];
afterEach(() => {
  for (const storage of storages) storage.close();
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  storages = [];
  directories = [];
});

function openStorage(filename = ":memory:"): SqliteStorage {
  const storage = SqliteStorage.open(filename);
  storages.push(storage);
  return storage;
}

function setup(): { time: FakeTime; store: DefinitionStore; storage: SqliteStorage } {
  const time = new FakeTime(1_000_000);
  const storage = openStorage();
  return { time, storage, store: new DefinitionStore({ storage, clock: time }) };
}

describe("DefinitionStore uploads", () => {
  it("answers a token as not found once it has waited 30 minutes", () => {
    const { time, store } = setup();
    const token = store.upload(layout("eu-west-1"), ALICE);
    time.advance(UPLOAD_TIME_TO_LIVE_MS - 1);
    expect(store.get(token, ALICE)?.kind).toBe("layout");
    time.advance(1);
    expect(store.get(token, ALICE)).toBeUndefined();
    expect(store.take(token, ALICE)).toBeUndefined();
  });

  it("drops the oldest upload of a kind at the 101st upload of that kind", () => {
    const { time, store } = setup();
    const tokens = Array.from({ length: MAX_UPLOADS_PER_KIND }, (_, index) => {
      time.advance(1);
      return store.upload(layout(`region-${index}`), ALICE);
    });
    const topologyToken = store.upload(topology("eu-west-1"), ALICE);
    const last = store.upload(layout("region-100"), ALICE);

    expect(store.get(tokens[0] ?? "", ALICE)).toBeUndefined();
    expect(store.get(tokens[1] ?? "", ALICE)).toBeDefined();
    expect(store.get(last, ALICE)).toBeDefined();
    expect(store.get(topologyToken, ALICE)?.kind).toBe("topology");
  });

  it("answers another Session's token as not found and keeps it for its owner", () => {
    const { store } = setup();
    const token = store.upload(topology("eu-west-1"), ALICE);
    expect(store.get(token, BOB)).toBeUndefined();
    expect(store.take(token, BOB)).toBeUndefined();
    expect(store.take("unknown-token", ALICE)).toBeUndefined();
    expect(store.take(token, ALICE)?.kind).toBe("topology");
    expect(store.take(token, ALICE)).toBeUndefined();
  });
});

describe("DefinitionStore applied definitions", () => {
  it("replaces only the definition of the named Data_Hall and kind", () => {
    const { store } = setup();
    store.apply(layout("eu-west-1", CONN, 1));
    store.apply(layout("eu-north-1"));
    store.apply(layout("eu-west-1", OTHER_CONN));
    store.apply(topology("eu-west-1"));
    store.apply(layout("eu-west-1", CONN, 2));

    expect(store.applied("layout", CONN, "eu-west-1")?.racks).toHaveLength(2);
    expect(store.applied("layout", CONN, "eu-north-1")?.regionName).toBe("eu-north-1");
    expect(store.applied("layout", OTHER_CONN, "eu-west-1")?.connectionId).toBe(OTHER_CONN);
    expect(store.applied("topology", CONN, "eu-west-1")?.entities).toHaveLength(1);
    expect(
      store
        .layoutDefinitions(CONN)
        .map((d) => d.regionName)
        .sort(),
    ).toEqual(["eu-north-1", "eu-west-1"]);
    expect(store.topology(CONN)).toHaveLength(1);
    expect(store.topology(OTHER_CONN)).toEqual([]);
  });

  it("keeps the applied definitions across a reopen of the SQLite file", () => {
    const directory = mkdtempSync(join(tmpdir(), "rackwalk-definitions-"));
    directories.push(directory);
    const file = join(directory, "rackwalk.db");
    const time = new FakeTime(0);

    const first = SqliteStorage.open(file);
    const store = new DefinitionStore({ storage: first, clock: time });
    store.apply(layout("eu-west-1", CONN, 1));
    store.apply(topology("eu-west-1"));
    const uploaded = store.upload(layout("eu-north-1"), ALICE);
    first.close();

    const reopened = new DefinitionStore({ storage: openStorage(file), clock: time });
    expect(reopened.problems()).toEqual([]);
    expect(reopened.applied("layout", CONN, "eu-west-1")).toEqual(
      layout("eu-west-1", CONN, 1).definition,
    );
    expect(reopened.applied("topology", CONN, "eu-west-1")).toEqual(
      topology("eu-west-1").definition,
    );
    expect(reopened.topology(CONN)).toMatchObject([
      { category: "entity", providerId: "sw-eu-west-1", kind: "switch" },
    ]);
    // Uploads are held in memory only.
    expect(reopened.get(uploaded, ALICE)).toBeUndefined();
  });
});
