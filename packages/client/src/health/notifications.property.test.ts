// Feature: hall-view, Property 12: Critical notification grouping.
// For all State_Sync updates, when the update holds at most 10 `critical-equipment` parts, the
// notifications are exactly one per part, each naming the Equipment_Kind, the entity, the
// Data_Hall, the Rack, and the reason; and when it holds more than 10, the notifications are
// exactly one grouped notification stating the count and the affected Data_Halls.
//
// **Validates: Requirements 3.12, 3.13**
//
// Each case draws 0 to 30 `critical-equipment` parts (with extra weight on 10 and 11, either side
// of the limit) and up to 5 `data-hall-list` and `hall` parts, shuffled together. The parts name
// Data_Halls from a pool of which only some are in the client's Data_Hall list, so the oracle
// expects an unlisted Data_Hall to be named by its identifier. A `data-hall-list` part may add an
// unlisted Data_Hall; `criticalNotifications` does not apply it, so that Data_Hall stays unlisted.
// The oracle checks the per-part notifications in part order, the grouped notification's count
// and its Data_Halls once each in the order the update first names them, that the ids differ
// within one result and repeat for the same update and `updateSequence`, and that neither the
// update nor the list changes.
import type {
  ConnectionId,
  CriticalEquipmentPart,
  DataHallId,
  DataHallListPart,
  DataHallSummary,
  HallPart,
  HealthReason,
  HealthRuleId,
  HealthState,
  ItemKey,
  KindName,
  RackId,
  StateSyncPart,
  StateSyncUpdate,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type DataHallListState, fromDataHallListResponse } from "../state/data-hall-list.js";
import {
  CRITICAL_GROUP_LIMIT,
  criticalNotifications,
  type DataHallName,
  type Notification,
} from "./notifications.js";

const NUM_RUNS = 200;

/** The Data_Halls that parts can name; the list holds a drawn subset of them. */
const HALL_POOL = Array.from({ length: 6 }, (_, i) => `c1:hall-${i}` as DataHallId);

interface Case {
  connectionId: ConnectionId;
  list: DataHallListState;
  update: StateSyncUpdate;
  /** `undefined` calls `criticalNotifications` without the argument. */
  updateSequence: number | undefined;
}

const arbHall = fc.constantFrom(...HALL_POOL);

const arbSummary = (id: DataHallId): fc.Arbitrary<DataHallSummary> =>
  fc.record({
    id: fc.constant(id),
    regionName: fc.string({ maxLength: 8 }),
    connectionId: fc.constant("c1" as ConnectionId),
    connectionName: fc.string({ maxLength: 8 }),
    health: fc.constantFrom<HealthState>("Healthy", "Degraded", "Critical", "Unknown"),
  });

const arbReason: fc.Arbitrary<HealthReason> = fc
  .record({
    rule: fc.option(fc.string({ maxLength: 6 }), { nil: undefined }),
    inputs: fc.array(
      fc.record({
        itemKey: fc.string({ maxLength: 6 }).map((s) => s as ItemKey),
        signal: fc.string({ maxLength: 6 }),
        value: fc.oneof(fc.string({ maxLength: 6 }), fc.integer(), fc.boolean()),
      }),
      { maxLength: 2 },
    ),
  })
  .map(({ rule, inputs }) =>
    rule === undefined ? { inputs } : { rule: rule as HealthRuleId, inputs },
  );

const arbCritical: fc.Arbitrary<CriticalEquipmentPart> = fc.record({
  kind: fc.constant("critical-equipment" as const),
  dataHall: arbHall,
  equipmentKind: fc
    .constantFrom("Host_Server", "VM_Server", "Switch_Equipment")
    .map((k) => k as KindName),
  entityName: fc.string({ maxLength: 10 }),
  rack: fc.integer({ min: 0, max: 5 }).map((i) => `rack-${i}` as RackId),
  reason: arbReason,
});

const arbListPart: fc.Arbitrary<DataHallListPart> = fc
  .tuple(fc.subarray(HALL_POOL, { maxLength: 2 }), fc.subarray(HALL_POOL, { maxLength: 2 }))
  .chain(([added, removed]) =>
    fc.record({
      kind: fc.constant("data-hall-list" as const),
      added: fc.tuple(...added.map(arbSummary)),
      removed: fc.constant(removed),
      changed: fc.constant([]),
    }),
  );

const arbHallPart: fc.Arbitrary<HallPart> = fc.record({
  kind: fc.constant("hall" as const),
  dataHall: arbHall,
  changes: fc.constant([
    {
      change: "data-hall-health" as const,
      health: { state: "Critical" as const, reason: { inputs: [] } },
    },
  ]),
  associations: fc.constant({ added: [], removed: [] }),
});

const arbCriticalCount = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 30 }) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(CRITICAL_GROUP_LIMIT, CRITICAL_GROUP_LIMIT + 1),
  },
);

const arbCase: fc.Arbitrary<Case> = fc
  .record({
    connectionId: fc.constantFrom("c1", "c2").map((c) => c as ConnectionId),
    listed: fc.subarray(HALL_POOL).chain((ids) => fc.tuple(...ids.map(arbSummary))),
    criticals: arbCriticalCount.chain((n) => fc.array(arbCritical, { minLength: n, maxLength: n })),
    others: fc.array(fc.oneof(arbListPart, arbHallPart), { maxLength: 5 }),
    updateSequence: fc.option(fc.nat(1000), { nil: undefined }),
  })
  .chain(({ connectionId, listed, criticals, others, updateSequence }) => {
    const all: StateSyncPart[] = [...criticals, ...others];
    const indices = all.map((_, i) => i);
    return fc
      .shuffledSubarray(indices, { minLength: all.length, maxLength: all.length })
      .map((order) => ({
        connectionId,
        list: fromDataHallListResponse({ dataHalls: listed, extensions: [] }),
        update: { connectionId, parts: order.map((i) => all[i] as StateSyncPart) },
        updateSequence,
      }));
  });

/** How the oracle expects a Data_Hall to be named (see the header). */
function expectedName(list: DataHallListState, id: DataHallId): DataHallName {
  const summary = list.dataHalls.get(id);
  return summary === undefined
    ? { id, listed: false }
    : { id, listed: true, regionName: summary.regionName, connectionName: summary.connectionName };
}

function run(c: Case): Notification[] {
  return c.updateSequence === undefined
    ? criticalNotifications(c.update, c.list)
    : criticalNotifications(c.update, c.list, c.updateSequence);
}

describe("Feature: hall-view, Property 12: Critical notification grouping", () => {
  it("gives one notification per critical part up to the limit and one grouped notification above it", () => {
    let none = 0;
    let perPart = 0;
    let grouped = 0;
    let unlistedNamed = 0;

    fc.assert(
      fc.property(arbCase, (c) => {
        const updateBefore = structuredClone(c.update);
        const listBefore = structuredClone(c.list);

        const notifications = run(c);
        const parts = c.update.parts.filter(
          (p): p is CriticalEquipmentPart => p.kind === "critical-equipment",
        );

        if (parts.length === 0) {
          expect(notifications).toEqual([]);
          none += 1;
        } else if (parts.length <= CRITICAL_GROUP_LIMIT) {
          expect(notifications).toEqual(
            parts.map((part) => ({
              kind: "critical-equipment",
              id: expect.any(String),
              connectionId: c.connectionId,
              equipmentKind: part.equipmentKind,
              entityName: part.entityName,
              dataHall: expectedName(c.list, part.dataHall),
              rack: part.rack,
              reason: part.reason,
            })),
          );
          perPart += 1;
        } else {
          const firstNamed: DataHallId[] = [];
          for (const part of parts) {
            if (!firstNamed.includes(part.dataHall)) firstNamed.push(part.dataHall);
          }
          expect(notifications).toEqual([
            {
              kind: "critical-group",
              id: expect.any(String),
              connectionId: c.connectionId,
              count: parts.length,
              dataHalls: firstNamed.map((id) => expectedName(c.list, id)),
            },
          ]);
          grouped += 1;
        }

        if (parts.some((p) => !c.list.dataHalls.has(p.dataHall))) unlistedNamed += 1;

        // Ids differ within one result and repeat for the same update and sequence.
        const ids = notifications.map(({ id }) => id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(run(c).map(({ id }) => id)).toEqual(ids);

        // Neither the update nor the list changes.
        expect(c.update).toEqual(updateBefore);
        expect(c.list).toEqual(listBefore);
      }),
      { numRuns: NUM_RUNS },
    );

    expect(none).toBeGreaterThan(0);
    expect(perPart).toBeGreaterThan(0);
    expect(grouped).toBeGreaterThan(0);
    expect(unlistedNamed).toBeGreaterThan(0);
  });
});
