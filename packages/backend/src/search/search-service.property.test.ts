// Feature: hall-model, Property 36: Search index completeness and currency.
// For all WorldStates, the Search_Service index holds exactly one record for every entity and every
// Component of every Data_Hall, each with its kind, name, identifier, Data_Hall (and, for an entity
// with Equipment, Row, Rack, and Rack_Slots) and the values of the search fields its
// Extension_Declaration names, as the current displayed state holds them.
//
// **Validates: Requirements 8.15, 8.24**
//
// Each case runs one to three Cloud_Connections side by side, each from its own
// `arbChangeEventSequence` case (with the fixture registry, whose kinds declare search fields), so
// the connections have different identifiers and can repeat each other's provider identifiers and
// Region names. A generated schedule interleaves the connections' actions:
// - a step: the connection's first action is the full refresh of its `initial` Inventory
//   (`initialStateOf`); later steps deliver its sequence's events in order (`applyStep`): values
//   changes, additions, removals of entities with their Components, removals of Components, pair
//   relationship changes, not-found read results, duplicates, and stale events, the last two of which
//   leave the state unchanged;
// - an extra full refresh of the current Inventory, rewritten by one to three operations: new names
//   and search-field values (set, changed, or left out), an entity moved to another Availability_Zone
//   of its Region (another Row), an entity moved to another or a new Region (another Data_Hall, with
//   the Links of its Components dropped, as Links stay within one Data_Hall), a Region left out with
//   every item in it (a Data_Hall removed), the `initial` Inventory again (moved entities return and
//   removed Data_Halls come back), the same Inventory (no update), or nothing at all. Its provider
//   order is the newest delivered so far, as a refresh taken now would carry;
// - `removeConnection`, after which the index holds nothing of the connection until its next
//   emission, which indexes the whole state again.
// Whatever the schedule leaves undelivered runs at the end, round robin.
//
// Each step's update is `diff(prev, next)`, and the index receives `apply({ update, state: next })`
// only where the update has a part, exactly as the State_Sync sink does (`state-sync.ts`). After
// every action, `records()` must equal, as a multiset, the oracle built from the states of the
// connections that the index holds (those with an emission since their last removal): one record
// per entity whose Region has a Data_Hall in the state's Layout and per Component of such an
// entity, with the Data_Hall found through the Layout's Region names, the Row, Rack, and Rack_Slots
// of the entity's Equipment found in the Layout, and the search fields that the registry's
// declarations mark, with the values that the item has. A few terms drawn from the records' names,
// identifiers, and search-field values, as substrings with their case changed and sometimes padded
// with white space, and a term that matches nothing, must give exactly the oracle's matching
// records, compared with `foldForSearch` (whose case folding the unit tests cover), gathered from
// `searchPage` page by page through its cursors. The order and the paging have their own
// properties (hall-view Properties 6 and 7).
//
// The coverage test counts, over a fixed-seed sample, that the cases reach several indexed
// connections, removals and reloads, Data_Halls removed and added, entities moving Data_Halls and
// Rows, Components removed with their entity, changed search-field values, steps without an update,
// and terms that match through a changed case and through a search field.
import type {
  Component,
  ConnectionId,
  DataHallId,
  Entity,
  EntityKey,
  FieldDecl,
  FieldValue,
  FieldValues,
  FieldValueType,
  Inventory,
  ItemKey,
  KindName,
  Link,
  PairAssociations,
  Region,
  SearchCursor,
  SearchRecord,
  StateSyncUpdate,
} from "@rackwalk/contract";
import { SEARCH_PAGE_SIZE } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbChangeEventSequence,
  type ChangeEventSequenceCase,
} from "../../test/support/arb/change-events.js";
import { FIXTURE_REGISTRY, Tape } from "../../test/support/arb/inventory.js";
import { placementsIn } from "../../test/support/arb/layout.js";
import {
  applyStep,
  initialStateOf,
  orderIn,
  worldOfSequence,
} from "../../test/support/sync-sequence.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { diff } from "../sync/diff.js";
import { emptyInventory, type WorldState } from "../sync/world-state.js";
import { foldForSearch, SearchService } from "./search-service.js";

const REGISTRY = FIXTURE_REGISTRY;
/** The Availability_Zone of an entity that belongs to no single Availability_Zone. */
const NO_ZONE = "none";
const TERMS_PER_STEP = 3;
const NO_MATCH_TERM = "\u0007-no-record-holds-this";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const REFRESH_OPS = [
  "fields",
  "move-zone",
  "move-region",
  "drop-region",
  "restore",
  "same",
  "empty",
] as const;

type RefreshOp = (typeof REFRESH_OPS)[number];

interface RefreshPlan {
  readonly ops: readonly RefreshOp[];
  readonly tape: readonly number[];
}

type Action =
  | { readonly kind: "step"; readonly connection: number }
  | { readonly kind: "refresh"; readonly connection: number; readonly refresh: RefreshPlan }
  | { readonly kind: "remove"; readonly connection: number };

interface SearchPlan {
  readonly sequences: readonly ChangeEventSequenceCase[];
  readonly actions: readonly Action[];
  readonly termTape: readonly number[];
}

function weighted<T>(...options: readonly [T, number][]): fc.Arbitrary<T> {
  return fc.oneof(...options.map(([value, weight]) => ({ arbitrary: fc.constant(value), weight })));
}

const arbRefreshOp: fc.Arbitrary<RefreshOp> = weighted<RefreshOp>(
  ["fields", 4],
  ["move-zone", 3],
  ["move-region", 3],
  ["drop-region", 2],
  ["restore", 2],
  ["same", 2],
  ["empty", 1],
);

const arbRefreshPlan: fc.Arbitrary<RefreshPlan> = fc.record({
  ops: fc.array(arbRefreshOp, { minLength: 1, maxLength: 3 }),
  tape: fc.array(fc.nat({ max: 0xffff }), { minLength: 1, maxLength: 32 }),
});

const arbAction: fc.Arbitrary<Action> = fc.oneof(
  {
    arbitrary: fc.record({ kind: fc.constant("step" as const), connection: fc.nat({ max: 8 }) }),
    weight: 6,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("refresh" as const),
      connection: fc.nat({ max: 8 }),
      refresh: arbRefreshPlan,
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("remove" as const), connection: fc.nat({ max: 8 }) }),
    weight: 1,
  },
);

const arbSearchPlan: fc.Arbitrary<SearchPlan> = fc.record({
  sequences: fc.uniqueArray(arbChangeEventSequence({ registry: REGISTRY, maxMutations: 6 }), {
    minLength: 1,
    maxLength: 3,
    selector: ({ connectionId }) => connectionId,
  }),
  actions: fc.array(arbAction, { maxLength: 24 }),
  termTape: fc.array(fc.nat({ max: 0xffff }), { minLength: 1, maxLength: 24 }),
});

// ---------------------------------------------------------------------------------------------
// The declared fields
// ---------------------------------------------------------------------------------------------

/** The fields that the registry's declarations declare for an entity kind or Component_Kind. */
function fieldDeclsOf(kind: KindName): readonly FieldDecl[] {
  const resolved = REGISTRY.kind(kind);
  if (
    resolved === undefined ||
    (resolved.category !== "entity" && resolved.category !== "component")
  ) {
    return [];
  }
  return resolved.decl.fields;
}

/** The values of the kind's search fields that the item has (Req 9.22). */
function searchFieldsOf(kind: KindName, fields: FieldValues): FieldValues {
  const result: FieldValues = {};
  for (const { name, searchField } of fieldDeclsOf(kind)) {
    const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (searchField === true && value !== undefined) {
      result[name] = value;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// The reports of the extra full refreshes
// ---------------------------------------------------------------------------------------------

function generatedValue(valueType: FieldValueType, tape: Tape): FieldValue {
  const n = tape.below(10_000);
  switch (valueType) {
    case "string":
      return `Sf-${n}-Xy`;
    case "number":
      return n;
    case "boolean":
      return tape.chance(1, 2);
    case "string-list":
      return [`Li-${n}`, `lI-${tape.below(100)}`];
    case "number-list":
      return [n, tape.below(100)];
    case "boolean-list":
      return [tape.chance(1, 2)];
  }
}

/** The fields with each search field kept, left out, or given a new value. */
function rewrittenFields(kind: KindName, fields: FieldValues, tape: Tape): FieldValues {
  const result: FieldValues = { ...fields };
  for (const { name, valueType, searchField } of fieldDeclsOf(kind)) {
    if (searchField !== true) {
      continue;
    }
    const choice = tape.below(4);
    if (choice === 1) {
      delete result[name];
    } else if (choice >= 2) {
      result[name] = generatedValue(valueType, tape);
    }
  }
  return result;
}

function renamed(name: string, tape: Tape): string {
  switch (tape.below(3)) {
    case 0:
      return name;
    case 1:
      return `${name}-Rn${tape.below(1_000)}`;
    default:
      return name.toUpperCase();
  }
}

/** Some entities and Components with new names and search-field values. */
function withRewrittenFields(inventory: Inventory, tape: Tape): Inventory {
  return {
    ...inventory,
    entities: inventory.entities.map((entity) =>
      tape.chance(1, 3)
        ? {
            ...entity,
            name: renamed(entity.name, tape),
            fields: rewrittenFields(entity.kind, entity.fields, tape),
          }
        : entity,
    ),
    components: inventory.components.map((component) =>
      tape.chance(1, 3)
        ? {
            ...component,
            name: renamed(component.name, tape),
            fields: rewrittenFields(component.kind, component.fields, tape),
          }
        : component,
    ),
  };
}

function hasZone(entity: Entity): entity is Entity & { availabilityZone: string } {
  return entity.availabilityZone !== undefined && entity.availabilityZone !== NO_ZONE;
}

function zonesOf(inventory: Inventory, region: string): string[] {
  return inventory.availabilityZones
    .filter((zone) => zone.region === region)
    .map(({ name }) => name);
}

/** One or two entities moved to another Availability_Zone of their Region, so to another Row. */
function withZoneMove(inventory: Inventory, tape: Tape): Inventory {
  const candidates = inventory.entities.filter(
    (entity) => hasZone(entity) && zonesOf(inventory, entity.region).length >= 2,
  );
  const moved = new Map<EntityKey, string>();
  for (const entity of tape.sample(candidates, 1 + tape.below(2))) {
    const others = zonesOf(inventory, entity.region).filter(
      (zone) => zone !== entity.availabilityZone,
    );
    moved.set(entity.key, tape.pick(others));
  }
  if (moved.size === 0) {
    return inventory;
  }
  return {
    ...inventory,
    entities: inventory.entities.map((entity) => {
      const zone = moved.get(entity.key);
      return zone === undefined ? entity : { ...entity, availabilityZone: zone };
    }),
  };
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * One entity moved to another Region of the Inventory or to a new one, so to another Data_Hall,
 * with an Availability_Zone of that Region where it belongs to one. The Links of its Components go,
 * because a Link joins two Components of one Data_Hall (Req 9.14).
 */
function withRegionMove(inventory: Inventory, tape: Tape): Inventory {
  if (inventory.entities.length === 0) {
    return inventory;
  }
  const entity = tape.pick(inventory.entities);
  const others = inventory.regions.map(({ name }) => name).filter((name) => name !== entity.region);
  const region =
    others.length === 0 || tape.chance(1, 3) ? `moved-${tape.below(3)}` : tape.pick(others);
  if (region === entity.region) {
    return inventory;
  }
  let availabilityZones = inventory.availabilityZones;
  let zone = entity.availabilityZone;
  if (hasZone(entity)) {
    const known = zonesOf(inventory, region);
    if (known.length > 0) {
      zone = tape.pick(known);
    } else {
      zone = `${region}-a`;
      availabilityZones = [...availabilityZones, { name: zone, region }].sort(
        (a, b) => compareCodeUnits(a.region, b.region) || compareCodeUnits(a.name, b.name),
      );
    }
  }
  const regions: Region[] = inventory.regions.some(({ name }) => name === region)
    ? inventory.regions
    : [...inventory.regions, { name: region }].sort((a, b) => compareCodeUnits(a.name, b.name));
  const own = new Set<ItemKey>(
    inventory.components
      .filter((component) => component.entityKey === entity.key)
      .map(({ key }) => key),
  );
  const movedEntity: Entity = { ...entity, region };
  if (zone !== undefined) {
    movedEntity.availabilityZone = zone;
  }
  return {
    ...inventory,
    regions,
    availabilityZones,
    entities: inventory.entities.map((item) => (item.key === entity.key ? movedEntity : item)),
    links: inventory.links.filter(
      (link) => !own.has(link.endpoints[0]) && !own.has(link.endpoints[1]),
    ),
  };
}

function withoutKeys(pairs: PairAssociations, removed: ReadonlySet<ItemKey>): PairAssociations {
  const kept: PairAssociations = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    const others = keys.filter((key) => !removed.has(key));
    if (others.length > 0) {
      kept[kind as KindName] = others;
    }
  }
  return kept;
}

function withoutReferences<T extends Entity | Component>(
  holder: T,
  removed: ReadonlySet<ItemKey>,
): T {
  const result: T = { ...holder };
  if (holder.groupEntities !== undefined) {
    result.groupEntities = holder.groupEntities.filter((key) => !removed.has(key));
  }
  if (holder.pairAssociations !== undefined) {
    const pairs = withoutKeys(holder.pairAssociations, removed);
    if (Object.keys(pairs).length > 0) {
      result.pairAssociations = pairs;
    } else {
      delete result.pairAssociations;
    }
  }
  return result;
}

/** The Inventory without one Region and every item in it or naming it, so one Data_Hall goes. */
function withoutRegion(inventory: Inventory, tape: Tape): Inventory {
  if (inventory.regions.length === 0) {
    return inventory;
  }
  const region = tape.pick(inventory.regions).name;
  const removed = new Set<ItemKey>();
  for (const entity of inventory.entities) {
    if (entity.region === region) {
      removed.add(entity.key);
    }
  }
  for (const component of inventory.components) {
    if (removed.has(component.entityKey)) {
      removed.add(component.key);
    }
  }
  for (const link of inventory.links) {
    if (removed.has(link.endpoints[0]) || removed.has(link.endpoints[1])) {
      removed.add(link.key);
    }
  }
  return {
    ...inventory,
    regions: inventory.regions.filter(({ name }) => name !== region),
    availabilityZones: inventory.availabilityZones.filter((zone) => zone.region !== region),
    entities: inventory.entities
      .filter(({ key }) => !removed.has(key))
      .map((entity) => withoutReferences(entity, removed)),
    components: inventory.components
      .filter(({ key }) => !removed.has(key))
      .map((component) => withoutReferences(component, removed)),
    links: inventory.links
      .filter(({ key }) => !removed.has(key))
      .map(
        (link): Link =>
          link.groupEntities === undefined
            ? link
            : { ...link, groupEntities: link.groupEntities.filter((key) => !removed.has(key)) },
      ),
  };
}

/** What an extra full refresh reports: the current Inventory rewritten by the plan's operations. */
function reportOf(
  state: WorldState,
  sequence: ChangeEventSequenceCase,
  refresh: RefreshPlan,
): Inventory {
  const tape = new Tape(refresh.tape);
  let inventory = state.inventory;
  for (const op of refresh.ops) {
    switch (op) {
      case "fields":
        inventory = withRewrittenFields(inventory, tape);
        break;
      case "move-zone":
        inventory = withZoneMove(inventory, tape);
        break;
      case "move-region":
        inventory = withRegionMove(inventory, tape);
        break;
      case "drop-region":
        inventory = withoutRegion(inventory, tape);
        break;
      case "restore":
        inventory = sequence.initial;
        break;
      case "same":
        break;
      case "empty":
        inventory = emptyInventory(state.connectionId);
        break;
    }
  }
  return inventory;
}

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/** The search records of one Cloud_Connection's state, by Property 36. */
function oracleRecords(state: WorldState): SearchRecord[] {
  const hallOfRegion = new Map<string, DataHallId>(
    state.layout.dataHalls.map(({ id, regionName }) => [regionName, id]),
  );
  const locationOf = new Map(
    placementsIn(state.layout).map(({ row, rack, placement }) => [
      placement.entityKey,
      {
        row: row.id,
        rack: rack.id,
        slots: [placement.firstSlot, placement.firstSlot + placement.slotSpan - 1] as [
          number,
          number,
        ],
      },
    ]),
  );
  const records: SearchRecord[] = [];
  const hallOfEntity = new Map<EntityKey, DataHallId>();
  const nameOfEntity = new Map<EntityKey, string>();
  for (const entity of state.inventory.entities) {
    const dataHall = hallOfRegion.get(entity.region);
    if (dataHall === undefined) {
      continue;
    }
    hallOfEntity.set(entity.key, dataHall);
    nameOfEntity.set(entity.key, entity.name);
    records.push({
      category: "entity",
      key: entity.key,
      kind: entity.kind,
      name: entity.name,
      providerId: entity.providerId,
      dataHall,
      searchFields: searchFieldsOf(entity.kind, entity.fields),
      ...(locationOf.get(entity.key) ?? {}),
    });
  }
  for (const component of state.inventory.components) {
    const dataHall = hallOfEntity.get(component.entityKey);
    if (dataHall === undefined) {
      continue;
    }
    records.push({
      category: "component",
      key: component.key,
      kind: component.kind,
      name: component.name,
      providerId: component.providerId,
      dataHall,
      searchFields: searchFieldsOf(component.kind, component.fields),
      entityKey: component.entityKey,
      entityName: nameOfEntity.get(component.entityKey) ?? "",
      panelFace: component.panelFace,
    });
  }
  return records;
}

/** JSON with sorted keys and without undefined properties, for comparing records. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            compareCodeUnits(a, b),
          ),
        )
      : inner,
  );
}

/** The records as a sorted list of their canonical texts: equal lists are equal multisets. */
function multiset(records: readonly SearchRecord[]): string[] {
  return records.map(canonical).sort(compareCodeUnits);
}

/** The texts that a term is matched against: the name, the identifier, every search-field value. */
function textsOf(record: SearchRecord): { readonly text: string; readonly field: boolean }[] {
  return [
    { text: record.name, field: false },
    { text: record.providerId, field: false },
    ...Object.values(record.searchFields).flatMap((value) =>
      (Array.isArray(value) ? value : [value]).map((scalar) => ({
        text: String(scalar),
        field: true,
      })),
    ),
  ];
}

function expectedMatches(records: readonly SearchRecord[], term: string): SearchRecord[] {
  const folded = foldForSearch(term.trim());
  if (folded.length === 0) {
    return [];
  }
  return records.filter((record) =>
    textsOf(record).some(({ text }) => foldForSearch(text).includes(folded)),
  );
}

function swapCase(text: string): string {
  return [...text]
    .map((char) => (char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase()))
    .join("");
}

interface Term {
  readonly term: string;
  readonly caseChanged: boolean;
  readonly fromField: boolean;
}

/** A substring of a record's text with its case changed and maybe padded, or a term matching nothing. */
function termOf(records: readonly SearchRecord[], tape: Tape): Term {
  if (records.length === 0 || tape.chance(1, 10)) {
    return { term: NO_MATCH_TERM, caseChanged: false, fromField: false };
  }
  const { text, field } = tape.pick(textsOf(tape.pick(records)));
  const start = tape.below(text.length);
  const part = text.slice(start, start + 1 + tape.below(text.length - start));
  const cased =
    [part, part.toUpperCase(), part.toLowerCase(), swapCase(part)][tape.below(4)] ?? part;
  const term = tape.chance(1, 5) ? ` ${cased}\t` : cased;
  return { term, caseChanged: cased !== part, fromField: field };
}

// ---------------------------------------------------------------------------------------------
// Running a case
// ---------------------------------------------------------------------------------------------

/** What one action did, with the index after it and the oracle's records. */
interface Observed {
  readonly kind: "initial" | "step" | "refresh" | "remove";
  readonly connectionId: ConnectionId;
  readonly prev: WorldState;
  readonly next: WorldState;
  /** The step's update; undefined for a removal. */
  readonly update: StateSyncUpdate | undefined;
  /** Whether the index received the update (it had a part). */
  readonly emitted: boolean;
  /** Whether the index held the connection before the action. */
  readonly wasIndexed: boolean;
  /** Whether the index received the update after a removal of the connection. */
  readonly reloaded: boolean;
  /** The connections that the index holds after the action. */
  readonly indexedCount: number;
  readonly service: SearchService;
  /** The oracle's records of every connection that the index holds. */
  readonly expected: readonly SearchRecord[];
  readonly terms: Tape;
}

interface Connection {
  readonly sequence: ChangeEventSequenceCase;
  state: WorldState;
  started: boolean;
  /** The next of the sequence's delivered steps. */
  next: number;
  /** The newest provider order delivered so far. */
  newest: number;
}

/** The latest receipt stamp of the Inventories, so that no Health_Signal lies in the future. */
function latestStamp(inventories: readonly Inventory[]): number {
  let latest = 0;
  for (const inventory of inventories) {
    for (const item of [...inventory.entities, ...inventory.components, ...inventory.links]) {
      for (const { reportedAt } of item.healthSignals) {
        latest = Math.max(latest, reportedAt);
      }
    }
  }
  return latest;
}

const SAME: RefreshPlan = { ops: ["same"], tape: [0] };

/** Runs every action of the case and calls `visit` after each one. */
function run(plan: SearchPlan, visit: (observed: Observed) => void): void {
  const service = new SearchService(REGISTRY);
  const connections: Connection[] = plan.sequences.map((sequence) => ({
    sequence,
    state: worldOfSequence(sequence),
    started: false,
    next: 0,
    newest: sequence.baselineOrder,
  }));
  const indexed = new Set<ConnectionId>();
  const removed = new Set<ConnectionId>();
  const terms = new Tape(plan.termTape);
  let now = latestStamp(plan.sequences.flatMap(({ initial, final }) => [initial, final]));

  const expectedRecords = (): SearchRecord[] =>
    connections
      .filter(({ sequence }) => indexed.has(sequence.connectionId))
      .flatMap(({ state }) => oracleRecords(state));

  const perform = (connection: Connection, action: Action): void => {
    const { sequence } = connection;
    const { connectionId } = sequence;
    const prev = connection.state;
    const wasIndexed = indexed.has(connectionId);
    now += 1;
    if (action.kind === "remove") {
      service.removeConnection(connectionId);
      indexed.delete(connectionId);
      removed.add(connectionId);
      visit({
        kind: "remove",
        connectionId,
        prev,
        next: prev,
        update: undefined,
        emitted: false,
        wasIndexed,
        reloaded: false,
        indexedCount: indexed.size,
        service,
        expected: expectedRecords(),
        terms,
      });
      return;
    }
    let kind: Observed["kind"];
    let next: WorldState;
    const step = sequence.steps[connection.next];
    if (!connection.started) {
      kind = "initial";
      next = initialStateOf(sequence, now);
      connection.started = true;
    } else if (action.kind === "step" && step !== undefined) {
      kind = "step";
      next = applyStep(prev, step, now);
      connection.next += 1;
      connection.newest = Math.max(connection.newest, step.event.order.value);
    } else {
      kind = "refresh";
      const refresh = action.kind === "refresh" ? action.refresh : SAME;
      next = applyRefresh(
        prev,
        {
          inventory: reportOf(prev, sequence, refresh),
          order: orderIn(sequence, connection.newest),
        },
        now,
      );
    }
    connection.state = next;
    // As the State_Sync sink: only an update with a part reaches the index.
    const update = diff(prev, next);
    const emitted = update.parts.length > 0;
    const reloaded = emitted && !wasIndexed && removed.has(connectionId);
    if (emitted) {
      service.apply({ update, state: next });
      indexed.add(connectionId);
    }
    visit({
      kind,
      connectionId,
      prev,
      next,
      update,
      emitted,
      wasIndexed,
      reloaded,
      indexedCount: indexed.size,
      service,
      expected: expectedRecords(),
      terms,
    });
  };

  const at = (index: number): Connection => connections[index % connections.length] as Connection;
  for (const action of plan.actions) {
    perform(at(action.connection), action);
  }
  // Whatever the schedule left undelivered, round robin.
  let pending = true;
  while (pending) {
    pending = false;
    connections.forEach((connection, index) => {
      if (!connection.started || connection.next < connection.sequence.steps.length) {
        perform(connection, { kind: "step", connection: index });
        pending = true;
      }
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * Each case maps the Layout and computes the Health_States once per action, and `npm test` runs
 * every test file in parallel, past Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 180_000;

/** Every match of the term, gathered page by page through the cursors of `searchPage`. */
function allMatches(service: SearchService, term: string): SearchRecord[] {
  const results: SearchRecord[] = [];
  let after: SearchCursor | undefined;
  for (;;) {
    const page = service.searchPage({ term, after });
    expect(page.results.length).toBeLessThanOrEqual(SEARCH_PAGE_SIZE);
    results.push(...page.results);
    if (page.nextCursor === undefined) {
      expect(results).toHaveLength(page.total);
      return results;
    }
    after = page.nextCursor;
  }
}

function checkIndex(observed: Observed): void {
  const { service, expected, terms } = observed;
  expect(multiset(service.records())).toEqual(multiset(expected));
  for (let i = 0; i < TERMS_PER_STEP; i += 1) {
    const { term } = termOf(expected, terms);
    expect(multiset(allMatches(service, term)), JSON.stringify(term)).toEqual(
      multiset(expectedMatches(expected, term)),
    );
  }
}

/** The labels of what one action exercised, for the coverage test. */
function labelsOf(observed: Observed): string[] {
  const labels: string[] = [];
  const { update, prev, next, expected } = observed;
  if (observed.indexedCount >= 2) {
    labels.push("several-connections-indexed");
  }
  if (observed.kind === "remove" && observed.wasIndexed) {
    labels.push("connection-removed");
  }
  if (observed.reloaded) {
    labels.push("reloaded-after-removal");
  }
  if (observed.kind !== "remove" && !observed.emitted && observed.wasIndexed) {
    labels.push("no-update");
  }
  for (const record of expected) {
    if (record.category === "entity" && record.row === undefined) {
      labels.push("entity-without-equipment");
    }
    if (record.category === "component" && Object.keys(record.searchFields).length > 0) {
      labels.push("component-search-field");
    }
  }
  // What the incremental path of `apply` had to follow.
  if (update !== undefined && observed.emitted && observed.wasIndexed) {
    for (const part of update.parts) {
      if (part.kind === "data-hall-list" && part.removed.length > 0) {
        labels.push("data-hall-removed");
      }
      if (part.kind === "data-hall-list" && part.added.length > 0) {
        labels.push("data-hall-added");
      }
    }
    const before = new Map(oracleRecords(prev).map((record) => [record.key, record]));
    for (const record of oracleRecords(next)) {
      const was = before.get(record.key);
      if (was === undefined || was.category !== "entity" || record.category !== "entity") {
        if (was !== undefined && canonical(was.searchFields) !== canonical(record.searchFields)) {
          labels.push("search-fields-changed");
        }
        continue;
      }
      if (canonical(was.searchFields) !== canonical(record.searchFields)) {
        labels.push("search-fields-changed");
      }
      if (was.dataHall !== record.dataHall) {
        labels.push("moved-data-hall");
      } else if (was.row !== undefined && record.row !== undefined && was.row !== record.row) {
        labels.push("moved-row");
      }
    }
    const entities = new Set(next.inventory.entities.map(({ key }) => key));
    const components = new Set(next.inventory.components.map(({ key }) => key));
    if (
      prev.inventory.components.some(
        ({ key, entityKey }) => !entities.has(entityKey) && !components.has(key),
      )
    ) {
      labels.push("components-removed-with-entity");
    }
  }
  return labels;
}

describe("Feature: hall-model, Property 36: Search index completeness and currency", () => {
  it(
    "holds exactly one current record for every entity and Component of every Data_Hall, and finds exactly the records that a term matches",
    () => {
      fc.assert(
        fc.property(arbSearchPlan, (plan) => {
          run(plan, checkIndex);
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates several connections, removals and reloads, Data_Hall changes, moves, changed search fields, steps without an update, and matching terms",
    () => {
      const plans = fc.sample(arbSearchPlan, { numRuns: 60, seed: 36_036 });
      const seen = new Set<string>();
      for (const plan of plans) {
        run(plan, (observed) => {
          for (const label of labelsOf(observed)) {
            seen.add(label);
          }
          const { term, caseChanged, fromField } = termOf(observed.expected, observed.terms);
          if (observed.service.searchPage({ term }).total > 0) {
            if (caseChanged) {
              seen.add("case-changed-term-matches");
            }
            if (fromField) {
              seen.add("search-field-term-matches");
            }
          }
        });
      }
      for (const label of [
        "several-connections-indexed",
        "connection-removed",
        "reloaded-after-removal",
        "no-update",
        "entity-without-equipment",
        "component-search-field",
        "data-hall-removed",
        "data-hall-added",
        "search-fields-changed",
        "moved-data-hall",
        "moved-row",
        "components-removed-with-entity",
        "case-changed-term-matches",
        "search-field-term-matches",
      ]) {
        expect(seen, label).toContain(label);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
