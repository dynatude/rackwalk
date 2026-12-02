// fast-check arbitraries for per-item Critical notifications (hall-polish tasks.md, task 32.5;
// design.md, Property 38).
//
// `arbNotification` builds one `CriticalEquipmentNotification` together with the public
// declarations that it is read against and the other inputs of `notificationBody`: the Health_Rule
// the caller resolves (`rule`), the Row, Rack, and Rack_Slots of the Equipment item, the names of
// the reason's input items, the arrival time, the time now, and a name budget.
//
// Summaries. A pool of Health_Rule identifiers, which holds identifiers that are also
// `Object.prototype` names (`constructor`, `toString`, `__proto__`), is split into rules with and
// without a summary (1 to 80 characters, hall-polish Req 11.14). Each rule with a summary is
// published by exactly one declaration, in its `healthRuleSummaries`; declarations without a
// summary leave the field out or give an empty record. `summaries` records the ground truth, so a
// test reads the expected summary from it and not from the declarations. The effective Health_Rule
// (`rule`, or the reason's own where `rule` is absent) is one with a summary in about half the
// cases, one without in about a third, and none otherwise.
import type {
  ConnectionId,
  DataHallId,
  ExtensionDeclarationPublic,
  FieldScalar,
  FieldValue,
  HealthReason,
  HealthRuleId,
  HealthSignalInput,
  ItemKey,
  KindName,
  RackId,
  RowId,
} from "@rackwalk/contract";
import fc from "fast-check";
import type {
  CriticalEquipmentNotification,
  DataHallName,
} from "../../../src/health/notifications.js";
import type { SlotLocation } from "../../../src/selection/association-panel.js";
import { arbPublicDeclarations } from "./declarations.js";

/** One generated notification with everything its body and details are written from. */
export interface NotificationCase {
  readonly notification: CriticalEquipmentNotification;
  readonly declarations: readonly ExtensionDeclarationPublic[];
  /** The summary of each Health_Rule that one of `declarations` publishes one for. */
  readonly summaries: ReadonlyMap<string, string>;
  /** The Health_Rule that the caller resolves; the reason's own applies where absent. */
  readonly rule: HealthRuleId | undefined;
  /** The Row, Rack, and Rack_Slots, where the open Data_Hall holds the Equipment item. */
  readonly location: SlotLocation | undefined;
  /** The names of the reason's input items that the caller knows. */
  readonly names: ReadonlyMap<string, string>;
  readonly arrivedAt: number;
  readonly now: number;
  /** The width of the line with the kind and the name; the default budget where absent. */
  readonly nameBudget: number | undefined;
}

/** Characters for names and values: ASCII, accented letters, astral code points, white space. */
const TEXT_UNIT = fc.constantFrom(
  "a",
  "b",
  "Z",
  "0",
  "7",
  "-",
  "_",
  ".",
  "/",
  " ",
  "\t",
  "\u00a0",
  "é",
  "ß",
  "Ω",
  "漢",
  "😀",
  "𝔸",
);

const arbText = (minLength: number, maxLength: number): fc.Arbitrary<string> =>
  fc.string({ unit: TEXT_UNIT, minLength, maxLength });

const arbScalar: fc.Arbitrary<FieldScalar> = fc.oneof(
  arbText(0, 12),
  fc.boolean(),
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
);

const arbFieldValue: fc.Arbitrary<FieldValue> = fc.oneof(
  { weight: 3, arbitrary: arbScalar },
  { weight: 1, arbitrary: fc.array(arbScalar, { maxLength: 3 }) },
);

const arbItemKey: fc.Arbitrary<ItemKey> = fc
  .constantFrom("vm:web-01", "host:h-1", "port:sw-1/7", "vif:web-01/eth0", "link:a-b")
  .map((key) => key as ItemKey);

const arbSignalInput: fc.Arbitrary<HealthSignalInput> = fc.record({
  itemKey: arbItemKey,
  signal: fc.oneof(
    fc.constantFrom("status", "linkState", "operState", "errorRate", "health"),
    arbText(1, 10),
  ),
  value: arbFieldValue,
});

/** Health_Rule identifiers, among them `Object.prototype` names. */
const RULE_POOL = [
  "vm-status-fault",
  "host-hardware-alarm",
  "port-down",
  "link-errors",
  "constructor",
  "toString",
  "__proto__",
] as const;

const rule = (id: string): HealthRuleId => id as HealthRuleId;

/** An entity name: short, empty, long, and with leading, inner, and trailing white space. */
const arbEntityName: fc.Arbitrary<string> = fc.oneof(
  arbText(0, 12),
  arbText(20, 70),
  fc
    .tuple(arbText(1, 30), fc.constantFrom(" ", "  ", "\t", "\u00a0 "), arbText(1, 30))
    .map(([a, gap, b]) => `${a}${gap}${b}`),
);

/** A Rack or Row identifier: under the Data_Hall identifier and its separator, or not. */
function arbPlaceId(hall: DataHallId): fc.Arbitrary<string> {
  return fc.oneof(
    arbText(1, 14).map((rest) => `${hall}/${rest}`),
    fc.constant(`${hall}/`),
    arbText(1, 14),
    arbText(1, 8).map((rest) => `${hall}${rest}`),
  );
}

/** The declarations, with the rules of `withSummary` each published by one of them. */
function arbDeclarationsWithSummaries(): fc.Arbitrary<{
  declarations: ExtensionDeclarationPublic[];
  summaries: Map<string, string>;
}> {
  return fc
    .record({
      set: arbPublicDeclarations({ maxExtensions: 2 }),
      withSummary: fc.subarray([...RULE_POOL]),
      texts: fc.array(arbText(1, 80), { minLength: RULE_POOL.length, maxLength: RULE_POOL.length }),
      owners: fc.array(fc.nat({ max: 100 }), {
        minLength: RULE_POOL.length,
        maxLength: RULE_POOL.length,
      }),
      emptyRecord: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
    })
    .map(({ set, withSummary, texts, owners, emptyRecord }) => {
      const count = set.declarations.length;
      const byDeclaration: [string, string][][] = set.declarations.map(() => []);
      const summaries = new Map<string, string>();
      for (const [index, id] of withSummary.entries()) {
        const text = texts[index] ?? "summary";
        const owner = (owners[index] ?? 0) % count;
        byDeclaration[owner]?.push([id, text]);
        summaries.set(id, text);
      }
      const declarations = set.declarations.map((decl, index): ExtensionDeclarationPublic => {
        const entries = byDeclaration[index] ?? [];
        if (entries.length > 0) {
          return { ...decl, healthRuleSummaries: Object.fromEntries(entries) };
        }
        return emptyRecord[index] === true ? { ...decl, healthRuleSummaries: {} } : decl;
      });
      return { declarations, summaries };
    });
}

/** The time since arrival: around each unit boundary of the time-since text, and anywhere. */
const arbElapsed: fc.Arbitrary<number> = fc.oneof(
  fc.constantFrom(0, 59_999, 60_000, 3_599_999, 3_600_000, 86_399_999, 86_400_000, 172_800_000),
  fc.nat({ max: 120_000 }),
  fc.nat({ max: 10 * 86_400_000 }),
);

/**
 * One per-item Critical notification with its declarations, with and without a summary of its
 * Health_Rule; see `NotificationCase`.
 */
export function arbNotification(): fc.Arbitrary<NotificationCase> {
  return arbDeclarationsWithSummaries().chain(({ declarations, summaries }) => {
    const withSummary = [...summaries.keys()];
    const withoutSummary = RULE_POOL.filter((id) => !summaries.has(id));
    const effectiveRule = fc.oneof(
      {
        weight: 3,
        arbitrary:
          withSummary.length > 0 ? fc.constantFrom(...withSummary) : fc.constant(undefined),
      },
      {
        weight: 2,
        arbitrary:
          withoutSummary.length > 0 ? fc.constantFrom(...withoutSummary) : fc.constant(undefined),
      },
      { weight: 1, arbitrary: fc.constant(undefined) },
    );
    const declaredKinds = declarations.flatMap((decl) => decl.equipmentKinds.map((k) => k.name));
    const hallId = fc
      .constantFrom("hall-a", "conn-1:eu-west-1", "r/1")
      .map((id) => id as DataHallId);
    return fc
      .record({
        hall: hallId,
        listed: fc.boolean(),
        regionName: arbText(1, 12),
        connectionName: arbText(1, 12),
        effective: effectiveRule,
        // Where the caller resolves the rule (an aggregated reason): the reason carries none, or
        // another rule that the resolved one overrides.
        resolvedByCaller: fc.boolean(),
        reasonOwnRule: fc.option(fc.constantFrom(...RULE_POOL), { nil: undefined }),
        inputs: fc.array(arbSignalInput, { maxLength: 4 }),
        determinedBy: fc.option(arbItemKey, { nil: undefined }),
        equipmentKind: fc.oneof(
          fc.constantFrom(...declaredKinds),
          fc.string({ unit: fc.constantFrom("A", "b", "_", "9"), minLength: 1, maxLength: 48 }),
        ),
        entityName: arbEntityName,
        names: fc.array(fc.tuple(arbItemKey, arbText(0, 10)), { maxLength: 3 }),
        arrivedAt: fc.nat({ max: 2_000_000_000_000 }),
        elapsed: arbElapsed,
        nameBudget: fc.option(fc.integer({ min: 0, max: 80 }), { nil: undefined }),
        placed: fc.boolean(),
        firstSlot: fc.integer({ min: 1, max: 48 }),
        slotSpan: fc.integer({ min: 1, max: 3 }),
        rowPosition: fc.integer({ min: 1, max: 60 }),
        rackPosition: fc.integer({ min: 1, max: 50 }),
      })
      .chain((r) =>
        fc
          .record({ rack: arbPlaceId(r.hall), row: arbPlaceId(r.hall) })
          .map(({ rack, row }): NotificationCase => {
            const dataHall: DataHallName = r.listed
              ? {
                  id: r.hall,
                  listed: true,
                  regionName: r.regionName,
                  connectionName: r.connectionName,
                }
              : { id: r.hall, listed: false };
            const callerRule =
              r.resolvedByCaller && r.effective !== undefined ? r.effective : undefined;
            const ownRule = r.resolvedByCaller ? r.reasonOwnRule : r.effective;
            const reason: HealthReason = {
              ...(ownRule === undefined || (r.resolvedByCaller && r.effective === undefined)
                ? {}
                : { rule: rule(ownRule) }),
              inputs: r.inputs,
              ...(r.determinedBy === undefined ? {} : { determinedBy: r.determinedBy }),
            };
            const notification: CriticalEquipmentNotification = {
              kind: "critical-equipment",
              id: "critical-equipment:0:conn-1:0",
              connectionId: "conn-1" as ConnectionId,
              equipmentKind: r.equipmentKind as KindName,
              entityName: r.entityName,
              dataHall,
              rack: rack as RackId,
              reason,
            };
            const location: SlotLocation | undefined = r.placed
              ? {
                  row: row as RowId,
                  rowPosition: r.rowPosition,
                  rack: rack as RackId,
                  rackPosition: r.rackPosition,
                  firstSlot: r.firstSlot,
                  slotSpan: r.slotSpan,
                }
              : undefined;
            return {
              notification,
              declarations,
              summaries,
              rule: callerRule === undefined ? undefined : rule(callerRule),
              location,
              names: new Map(r.names),
              arrivedAt: r.arrivedAt,
              now: r.arrivedAt + r.elapsed,
              nameBudget: r.nameBudget,
            };
          }),
      );
  });
}
