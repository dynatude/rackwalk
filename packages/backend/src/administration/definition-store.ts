// DefinitionStore (administration design.md, design choices 6, 7, and 8, "SavedConnectionStore,
// DefinitionStore, and the cipher", and "SQLite tables"; Req 1.6, 3.1, 3.14, 3.17, 5.1, 5.11,
// 5.12, 5.14).
//
// The store keeps two sets of Layout_Definitions and Topology_Definitions:
// - Uploaded: a definition that passed every upload check waits in memory under an opaque random
//   token, owned by the Session that uploaded it, for 30 minutes (design choice 6). At most 100
//   wait per kind; an upload beyond that drops the oldest of its kind. Nothing durable changes on
//   upload (Req 3.1, 5.1). `get` and `take` answer an expired token, an unknown token, and another
//   Session's token alike, as not found, so an apply cannot tell them apart.
// - Applied: at most one Layout_Definition and one Topology_Definition per Data_Hall, in SQLite
//   through `Storage`, so they stay in effect across a restart (Req 3.14, 5.14). Applying one
//   replaces the one in effect for its Data_Hall and keeps every other (Req 3.17, 5.11; design
//   choice 7). The store writes the row first and changes its in-memory copy only after the write
//   succeeds, so a failed write leaves the definitions in effect as they were.
//
// `layoutDefinitions(connectionId)` gives the State_Sync the applied Layout_Definitions of a
// Cloud_Connection, and `topology(connectionId)` gives the Inventory_Service the `TopologyItem`s
// of its applied Topology_Definitions through `toTopologyItems` (Req 5.12), each in Data_Hall
// order. Normalization leaves out the items whose kind no enabled declaration declares, so the
// stored definition keeps them for the export (Req 5.18) and the decode here checks the shape only.
//
// `removeConnection(connectionId)` drops every uploaded and applied definition that names a
// Data_Hall of the Cloud_Connection, including the applied rows that could not be read (design
// choice 8; Req 1.6).
//
// A stored row whose schema version, JSON, or shape this build cannot use, or whose definition
// names another Data_Hall than the row, is left out with a problem, so a restart never throws on a
// stored row. The clock comes from `adapters/runtime.ts`. This module logs nothing.
import { randomBytes } from "node:crypto";
import {
  type Brand,
  type ConnectionId,
  type DataHallId,
  type LayoutDefinition,
  layoutDefinitionFileSchema,
  type TopologyDefinitionFile,
  type TopologyItem,
  toTopologyItems,
} from "@rackwalk/contract";
import { z } from "zod";
import type { Clock } from "../adapters/runtime.js";
import type { SessionKey } from "../auth/session-store.js";
import { dataHallId } from "../core/keys.js";
import type {
  AppliedDefinitionKind,
  DecodeStored,
  Storage,
  StoredDefinitionProblem,
} from "../storage/storage.js";

/** How long an uploaded definition waits for an apply: 30 minutes (design choice 6). */
export const UPLOAD_TIME_TO_LIVE_MS = 30 * 60 * 1_000;

/** How many uploaded definitions of one kind wait at most (design choice 6). */
export const MAX_UPLOADS_PER_KIND = 100;

/** The opaque token under which an uploaded definition waits. */
export type UploadToken = Brand<string, "UploadToken">;

/** A Layout_Definition or a Topology_Definition, tagged with its kind. */
export type Definition =
  | { readonly kind: "layout"; readonly definition: LayoutDefinition }
  | { readonly kind: "topology"; readonly definition: TopologyDefinitionFile };

/** The definition type of each kind. */
export type DefinitionOf<K extends AppliedDefinitionKind> = Extract<
  Definition,
  { kind: K }
>["definition"];

export interface DefinitionStoreOptions {
  readonly storage: Pick<
    Storage,
    "loadAppliedDefinitions" | "saveAppliedDefinition" | "deleteAppliedDefinition"
  >;
  readonly clock: Clock;
  /** Draws an opaque token; 32 random bytes in base64url unless a test gives another. */
  readonly randomToken?: () => string;
}

interface Upload {
  readonly session: SessionKey;
  readonly uploadedAt: number;
  readonly item: Definition;
}

interface Applied<K extends AppliedDefinitionKind> {
  readonly connectionId: ConnectionId;
  readonly definition: DefinitionOf<K>;
}

/** How many draws `upload` makes before it gives up; a fresh token is found at the first. */
const MAX_DRAWS = 1_000;

function systemToken(): string {
  return randomBytes(32).toString("base64url");
}

// ---------------------------------------------------------------------------------------------
// Decoding stored rows
// ---------------------------------------------------------------------------------------------

const fieldScalarSchema = z.union([z.string(), z.number(), z.boolean()]);
const fieldsSchema = z.record(z.string(), z.union([fieldScalarSchema, z.array(fieldScalarSchema)]));

/**
 * The shape of a stored Topology_Definition. It checks the structure only and accepts any kind
 * name, because an entry whose Extension is disabled stays in effect for the export (Req 5.18)
 * and normalization leaves it out of the Inventory (Req 5.12).
 */
const storedTopologySchema = z.object({
  connectionId: z.string().min(1),
  regionName: z.string().min(1),
  entities: z.array(
    z.object({
      kind: z.string(),
      id: z.string(),
      name: z.string(),
      region: z.string(),
      availabilityZone: z.string().optional(),
      fields: fieldsSchema.optional(),
    }),
  ),
  components: z.array(
    z.object({
      kind: z.string(),
      id: z.string(),
      name: z.string(),
      entityId: z.string(),
      fields: fieldsSchema.optional(),
    }),
  ),
  links: z.array(
    z.object({
      kind: z.string(),
      id: z.string(),
      componentIds: z.tuple([z.string(), z.string()]),
      fields: fieldsSchema.optional(),
    }),
  ),
  memberships: z.array(
    z.object({ associationKind: z.string(), memberId: z.string(), groupEntityId: z.string() }),
  ),
});

const decodeLayout: DecodeStored<LayoutDefinition> = (json) => {
  const parsed = layoutDefinitionFileSchema.safeParse(json);
  return parsed.success ? parsed.data : undefined;
};

const decodeTopology: DecodeStored<TopologyDefinitionFile> = (json) => {
  const parsed = storedTopologySchema.safeParse(json);
  // JSON holds no `undefined`, so the parsed optional fields are absent rather than undefined; the
  // branded identifiers and kind names are the strings that the Topology_Parser accepted.
  return parsed.success ? (parsed.data as TopologyDefinitionFile) : undefined;
};

const NAME: Record<AppliedDefinitionKind, string> = {
  layout: "Layout_Definition",
  topology: "Topology_Definition",
};

const PROBLEM_KIND: Record<AppliedDefinitionKind, StoredDefinitionProblem["kind"]> = {
  layout: "stored-layout-definition-unreadable",
  topology: "stored-topology-definition-unreadable",
};

function kindOfProblem(problem: StoredDefinitionProblem): AppliedDefinitionKind {
  return problem.kind === PROBLEM_KIND.layout ? "layout" : "topology";
}

function hallOf(definition: { connectionId: ConnectionId; regionName: string }): DataHallId {
  return dataHallId(definition.connectionId, definition.regionName);
}

// ---------------------------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------------------------

/** The uploaded definitions in memory and the applied definitions per Data_Hall in SQLite. */
export class DefinitionStore {
  readonly #storage: DefinitionStoreOptions["storage"];
  readonly #clock: Clock;
  readonly #randomToken: () => string;
  /** The uploads of each kind, oldest first (a `Map` keeps insertion order). */
  readonly #uploads: Record<AppliedDefinitionKind, Map<UploadToken, Upload>> = {
    layout: new Map(),
    topology: new Map(),
  };
  readonly #layouts = new Map<DataHallId, Applied<"layout">>();
  readonly #topologies = new Map<DataHallId, Applied<"topology"> & { items: TopologyItem[] }>();
  #problems: StoredDefinitionProblem[] = [];

  /** Opens the store and loads the applied definitions that `storage` holds (Req 3.14, 5.14). */
  constructor(options: DefinitionStoreOptions) {
    this.#storage = options.storage;
    this.#clock = options.clock;
    this.#randomToken = options.randomToken ?? systemToken;

    const layouts = this.#storage.loadAppliedDefinitions("layout", decodeLayout);
    const topologies = this.#storage.loadAppliedDefinitions("topology", decodeTopology);
    const problems = [...layouts.problems, ...topologies.problems];
    for (const record of layouts.definitions) {
      if (this.#namesRow("layout", record, problems)) {
        this.#layouts.set(record.dataHall, record);
      }
    }
    for (const record of topologies.definitions) {
      if (this.#namesRow("topology", record, problems)) {
        this.#topologies.set(record.dataHall, {
          ...record,
          items: toTopologyItems(record.definition),
        });
      }
    }
    this.#problems = problems;
  }

  /**
   * The stored rows that were not used when the store opened and that no apply or removal has
   * replaced since, for the records of Administrators. No problem quotes stored content.
   */
  problems(): readonly StoredDefinitionProblem[] {
    return this.#problems;
  }

  // -- Uploaded definitions (design choice 6) --------------------------------------------------

  /**
   * Keeps a valid uploaded definition for `session` and returns its token. Drops the expired
   * uploads, then the oldest of the kind while 100 or more of it wait.
   */
  upload(item: Definition, session: SessionKey): UploadToken {
    const now = this.#clock.now();
    this.#dropExpired(now);
    const uploads = this.#uploads[item.kind];
    while (uploads.size >= MAX_UPLOADS_PER_KIND) {
      const oldest = uploads.keys().next();
      if (oldest.done === true) break;
      uploads.delete(oldest.value);
    }
    const token = this.#freshToken();
    uploads.set(token, { session, uploadedAt: now, item: structuredClone(item) });
    return token;
  }

  /**
   * The uploaded definition under `token`, which stays uploaded; `undefined` where the token is
   * unknown, expired, or another Session's.
   */
  get(token: string, session: SessionKey): Definition | undefined {
    return this.#find(token, session)?.upload.item;
  }

  /**
   * Removes and returns the uploaded definition under `token`; `undefined`, removing nothing,
   * where the token is unknown, expired, or another Session's.
   */
  take(token: string, session: SessionKey): Definition | undefined {
    const found = this.#find(token, session);
    if (found === undefined) return undefined;
    this.#uploads[found.upload.item.kind].delete(found.token);
    return found.upload.item;
  }

  // -- Applied definitions (design choice 7) ---------------------------------------------------

  /**
   * Puts a definition in effect for the Data_Hall that it names, in place of the one of its kind
   * in effect there before, and keeps every other Data_Hall's (Req 3.17, 5.11). Persists first; a
   * failed write throws and changes nothing.
   */
  apply(item: Definition): void {
    const definition = structuredClone(item.definition);
    const hall = hallOf(definition);
    this.#storage.saveAppliedDefinition(item.kind, hall, definition.connectionId, definition);
    if (item.kind === "layout") {
      this.#layouts.set(hall, {
        connectionId: definition.connectionId,
        definition: definition as LayoutDefinition,
      });
    } else {
      const topology = definition as TopologyDefinitionFile;
      this.#topologies.set(hall, {
        connectionId: topology.connectionId,
        definition: topology,
        items: toTopologyItems(topology),
      });
    }
    this.#problems = this.#problems.filter(
      (problem) => !(problem.dataHall === hall && kindOfProblem(problem) === item.kind),
    );
  }

  /**
   * Takes the definition of `kind` out of effect for one Data_Hall, as the rollback of a failed
   * apply does where none was in effect before. Deletes the row first; a failed delete throws and
   * changes nothing.
   */
  withdraw(kind: AppliedDefinitionKind, connectionId: ConnectionId, regionName: string): void {
    const hall = dataHallId(connectionId, regionName);
    this.#storage.deleteAppliedDefinition(kind, hall);
    if (kind === "layout") {
      this.#layouts.delete(hall);
    } else {
      this.#topologies.delete(hall);
    }
  }

  /** The definition of `kind` in effect for one Data_Hall, if any, as the exports read it. */
  applied<K extends AppliedDefinitionKind>(
    kind: K,
    connectionId: ConnectionId,
    regionName: string,
  ): DefinitionOf<K> | undefined {
    const hall = dataHallId(connectionId, regionName);
    const applied = kind === "layout" ? this.#layouts.get(hall) : this.#topologies.get(hall);
    return applied?.definition as DefinitionOf<K> | undefined;
  }

  /** The applied Layout_Definitions of a Cloud_Connection, in Data_Hall order, for the State_Sync. */
  layoutDefinitions(connectionId: ConnectionId): readonly LayoutDefinition[] {
    return ofConnection(this.#layouts, connectionId).map((applied) => applied.definition);
  }

  /**
   * The `TopologyItem`s of a Cloud_Connection's applied Topology_Definitions, Data_Hall by
   * Data_Hall in Data_Hall order, for the Inventory_Service (Req 5.12).
   */
  topology(connectionId: ConnectionId): readonly TopologyItem[] {
    return ofConnection(this.#topologies, connectionId).flatMap((applied) => applied.items);
  }

  // -- Removal (design choice 8) ---------------------------------------------------------------

  /**
   * Drops every uploaded and applied definition that names a Data_Hall of the Cloud_Connection,
   * and its applied rows that could not be read (Req 1.6). Deletes the rows first; a failed delete
   * throws and leaves the in-memory copy of the rows not yet deleted.
   */
  removeConnection(connectionId: ConnectionId): void {
    for (const uploads of Object.values(this.#uploads)) {
      for (const [token, upload] of uploads) {
        if (upload.item.definition.connectionId === connectionId) uploads.delete(token);
      }
    }
    for (const [hall, applied] of this.#layouts) {
      if (applied.connectionId !== connectionId) continue;
      this.#storage.deleteAppliedDefinition("layout", hall);
      this.#layouts.delete(hall);
    }
    for (const [hall, applied] of this.#topologies) {
      if (applied.connectionId !== connectionId) continue;
      this.#storage.deleteAppliedDefinition("topology", hall);
      this.#topologies.delete(hall);
    }
    for (const problem of this.#problems) {
      if (problem.connectionId !== connectionId) continue;
      this.#storage.deleteAppliedDefinition(kindOfProblem(problem), problem.dataHall);
      this.#problems = this.#problems.filter((other) => other !== problem);
    }
  }

  // -- Internals -------------------------------------------------------------------------------

  /** Whether a loaded row's definition names the row's Data_Hall; records a problem where not. */
  #namesRow(
    kind: AppliedDefinitionKind,
    record: {
      dataHall: DataHallId;
      connectionId: ConnectionId;
      definition: DefinitionOf<AppliedDefinitionKind>;
    },
    problems: StoredDefinitionProblem[],
  ): boolean {
    if (
      hallOf(record.definition) === record.dataHall &&
      record.definition.connectionId === record.connectionId
    ) {
      return true;
    }
    const name = NAME[kind];
    problems.push({
      kind: PROBLEM_KIND[kind],
      connectionId: record.connectionId,
      dataHall: record.dataHall,
      reason: "invalid-content",
      problem: `The applied ${name} of Data_Hall ${record.dataHall} is not used: it names another Data_Hall than its row. The Data_Hall has no applied ${name} until an Administrator applies one again.`,
    });
    return false;
  }

  #find(token: string, session: SessionKey): { token: UploadToken; upload: Upload } | undefined {
    this.#dropExpired(this.#clock.now());
    for (const uploads of Object.values(this.#uploads)) {
      const upload = uploads.get(token as UploadToken);
      if (upload !== undefined) {
        return upload.session === session ? { token: token as UploadToken, upload } : undefined;
      }
    }
    return undefined;
  }

  /** Drops every upload that has waited 30 minutes or longer. */
  #dropExpired(now: number): void {
    for (const uploads of Object.values(this.#uploads)) {
      for (const [token, upload] of uploads) {
        if (now - upload.uploadedAt >= UPLOAD_TIME_TO_LIVE_MS) uploads.delete(token);
      }
    }
  }

  #freshToken(): UploadToken {
    for (let draw = 0; draw < MAX_DRAWS; draw += 1) {
      const candidate = this.#randomToken() as UploadToken;
      if (!this.#uploads.layout.has(candidate) && !this.#uploads.topology.has(candidate)) {
        return candidate;
      }
    }
    throw new Error(`No unused upload token was drawn in ${MAX_DRAWS} draws.`);
  }
}

/** The applied definitions of one Cloud_Connection, in Data_Hall order. */
function ofConnection<T extends { connectionId: ConnectionId }>(
  applied: ReadonlyMap<DataHallId, T>,
  connectionId: ConnectionId,
): T[] {
  return [...applied]
    .filter(([, entry]) => entry.connectionId === connectionId)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, entry]) => entry);
}
