// fast-check arbitraries for Cloud_Connection_Status values and State_Sync updates that carry them
// (access-and-audit tasks.md, task 7.7; design.md, design choice 9, Property 10; Req 2.6).
//
// `arbCloudConnectionStatus` gives statuses with and without `unavailableError`, the error recorded
// with a Cloud_Connection's Unavailable mark (hall-model Req 8.7). The error text is at times empty,
// names a Secret_Reference as a CloudConnectionError problem does, or is any text. Most statuses
// keep the error to `unavailable: true`, as the contract states; some carry it with
// `unavailable: false`, so the redaction is checked on every shape the type admits.
//
// `arbRedactionCase` gives one State_Sync update of one Cloud_Connection and the open Data_Halls of
// one client. The update holds `data-hall-list`, `hall`, and `critical-equipment` parts over a small
// pool of Data_Halls. Each `hall` part holds a mix of changes: `connection-status` changes with and
// without `unavailableError` (several in one part at times), `data-hall-health` changes, which a
// client without the Data_Hall open still receives, and other changes that the projection passes
// through unread. The open set is a subset of the pool and can hold a Data_Hall that the update does
// not name.
import type {
  CloudConnectionStatus,
  ConnectionId,
  CriticalEquipmentPart,
  DataHallId,
  DataHallListPart,
  EntityKey,
  FeatureId,
  HallChange,
  HallPart,
  HealthEntry,
  KindName,
  ProviderId,
  StateSyncPart,
  StateSyncUpdate,
} from "@rackwalk/contract";
import fc from "fast-check";
import { dataHallId, entityKey, rackId, rowId } from "../../../src/core/keys.js";

// ---------------------------------------------------------------------------------------------
// Cloud_Connection_Status
// ---------------------------------------------------------------------------------------------

/** Error texts as a CloudConnectionError problem gives them, plus edge cases. */
const ERROR_TEXTS: readonly string[] = [
  "",
  "Authentication failed for Cloud_Connection sim-1.",
  "The secret named by environment variable RACKWALK_AWS_KEY could not be read.",
  "The secret store entry aws/prod/read-only could not be read.",
  "Simulated authentication failure.",
];

export const arbUnavailableError: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...ERROR_TEXTS),
  fc.string({ maxLength: 80 }),
);

/**
 * A Cloud_Connection_Status. `withError` forces an `unavailableError` to be present (`true`) or
 * absent (`false`); unset, about half of the statuses carry one.
 */
export function arbCloudConnectionStatusWith(
  options: { withError?: boolean } = {},
): fc.Arbitrary<CloudConnectionStatus> {
  const arbHasError =
    options.withError === undefined ? fc.boolean() : fc.constant(options.withError);
  return fc
    .record({
      lastSuccessfulRefresh: fc.option(fc.integer({ min: 0, max: 4_102_444_800_000 }), {
        nil: null,
      }),
      refreshInterval: fc.integer({ min: 5, max: 300 }).map((seconds) => seconds * 1_000),
      readRequestsFailing: fc.boolean(),
      hasError: arbHasError,
      /** Whether an error goes with `unavailable: false`, which the type admits. */
      inconsistent: fc.oneof(
        { arbitrary: fc.constant(false), weight: 4 },
        { arbitrary: fc.constant(true), weight: 1 },
      ),
      unavailableWithoutError: fc.boolean(),
      error: arbUnavailableError,
    })
    .map((raw): CloudConnectionStatus => {
      const base = {
        lastSuccessfulRefresh: raw.lastSuccessfulRefresh,
        refreshInterval: raw.refreshInterval,
        readRequestsFailing: raw.readRequestsFailing,
      };
      if (!raw.hasError) {
        return { ...base, unavailable: raw.unavailableWithoutError };
      }
      return { ...base, unavailable: !raw.inconsistent, unavailableError: raw.error };
    });
}

/** Cloud_Connection_Status values, about half with an `unavailableError`. */
export const arbCloudConnectionStatus: fc.Arbitrary<CloudConnectionStatus> =
  arbCloudConnectionStatusWith();

// ---------------------------------------------------------------------------------------------
// State_Sync updates
// ---------------------------------------------------------------------------------------------

const CONNECTION_ID = "sim-redaction" as ConnectionId;
const REGIONS = ["region-a", "region-b", "region-c", "region-d"] as const;

/** The Data_Halls that generated updates and open sets draw from. */
export const REDACTION_DATA_HALLS: readonly DataHallId[] = REGIONS.map((region) =>
  dataHallId(CONNECTION_ID, region),
);

const arbDataHall: fc.Arbitrary<DataHallId> = fc.constantFrom(...REDACTION_DATA_HALLS);

const arbEntityKey: fc.Arbitrary<EntityKey> = fc
  .constantFrom("host-1", "vm-1", "vm-2", "switch-1")
  .map((providerId) => entityKey(CONNECTION_ID, providerId as ProviderId));

const arbHealthEntry: fc.Arbitrary<HealthEntry> = fc.oneof(
  fc.constant<HealthEntry>({ state: "Healthy" }),
  fc
    .constantFrom("Degraded", "Critical", "Unknown" as const)
    .map((state): HealthEntry => ({ state, reason: { inputs: [] } })),
);

/** A change that the projection passes through without reading it. */
function arbOtherChange(dataHall: DataHallId): fc.Arbitrary<HallChange> {
  const row = rowId(dataHall, 1);
  return fc.oneof(
    fc.constant<HallChange>({ change: "row-removed", id: row }),
    fc.constant<HallChange>({ change: "rack-removed", id: rackId(row, 1) }),
    arbEntityKey.map((key): HallChange => ({ change: "entity-removed", key })),
    fc
      .tuple(arbEntityKey, arbHealthEntry)
      .map(([key, health]): HallChange => ({ change: "item-health", key, health })),
    fc
      .tuple(arbEntityKey, arbHealthEntry)
      .map(([key, health]): HallChange => ({ change: "equipment-health", entityKey: key, health })),
    fc.subarray(["hosts", "vms", "network-interfaces"]).map(
      (features): HallChange => ({
        change: "capability-set",
        capabilitySet: features as FeatureId[],
      }),
    ),
  );
}

function arbHallChange(dataHall: DataHallId): fc.Arbitrary<HallChange> {
  return fc.oneof(
    {
      arbitrary: arbCloudConnectionStatus.map(
        (status): HallChange => ({ change: "connection-status", status }),
      ),
      weight: 3,
    },
    {
      arbitrary: arbHealthEntry.map(
        (health): HallChange => ({ change: "data-hall-health", health }),
      ),
      weight: 2,
    },
    { arbitrary: arbOtherChange(dataHall), weight: 3 },
  );
}

const arbHallPart: fc.Arbitrary<HallPart> = arbDataHall.chain((dataHall) =>
  fc.array(arbHallChange(dataHall), { maxLength: 6 }).map(
    (changes): HallPart => ({
      kind: "hall",
      dataHall,
      changes,
      associations: { added: [], removed: [] },
    }),
  ),
);

const arbDataHallListPart: fc.Arbitrary<DataHallListPart> = fc
  .record({
    added: fc.subarray([...REDACTION_DATA_HALLS], { maxLength: 2 }),
    removed: fc.subarray([...REDACTION_DATA_HALLS], { maxLength: 2 }),
  })
  .map(
    ({ added, removed }): DataHallListPart => ({
      kind: "data-hall-list",
      added: added.map((id, index) => ({
        id,
        regionName: REGIONS[index % REGIONS.length] as string,
        connectionId: CONNECTION_ID,
        connectionName: "Redaction lab",
        health: "Healthy",
      })),
      removed,
      changed: [],
    }),
  );

const arbCriticalPart: fc.Arbitrary<CriticalEquipmentPart> = arbDataHall.map(
  (dataHall): CriticalEquipmentPart => ({
    kind: "critical-equipment",
    dataHall,
    equipmentKind: "VM_Server" as KindName,
    entityName: "vm-1",
    rack: rackId(rowId(dataHall, 1), 1),
    reason: { inputs: [] },
  }),
);

/**
 * A State_Sync update: at most one `data-hall-list` part, at most one `hall` part per Data_Hall,
 * and any number of `critical-equipment` parts, in a shuffled order.
 */
export const arbRedactionUpdate: fc.Arbitrary<StateSyncUpdate> = fc
  .record({
    list: fc.option(arbDataHallListPart, { nil: undefined }),
    halls: fc.uniqueArray(arbHallPart, { maxLength: 4, selector: (part) => part.dataHall }),
    critical: fc.array(arbCriticalPart, { maxLength: 3 }),
  })
  .chain(({ list, halls, critical }) => {
    const parts: StateSyncPart[] = [...(list === undefined ? [] : [list]), ...halls, ...critical];
    return fc.shuffledSubarray(parts, { minLength: parts.length, maxLength: parts.length });
  })
  .map((parts): StateSyncUpdate => ({ connectionId: CONNECTION_ID, parts }));

/** One update and the open Data_Halls of one client. */
export interface RedactionCase {
  readonly update: StateSyncUpdate;
  readonly openDataHalls: ReadonlySet<DataHallId>;
}

export const arbRedactionCase: fc.Arbitrary<RedactionCase> = fc
  .record({
    update: arbRedactionUpdate,
    open: fc.subarray([...REDACTION_DATA_HALLS]),
  })
  .map(({ update, open }) => ({ update, openDataHalls: new Set(open) }));
