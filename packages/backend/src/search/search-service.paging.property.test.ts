// Feature: hall-view, Property 7: Search keyset paging partitions the ordered matches (backend).
// For all ordered match lists and a fixed index, the first page and the successively
// cursor-requested pages of 100 are disjoint, appear in the order of the ordered match list, and
// together equal the whole ordered list, and the reported total equals the number of all matches;
// and for all index changes between two page requests, a record present and unchanged in both the
// index snapshot before and the one after is, relative to the cursor's sort key, neither returned
// on both pages nor skipped by both.
//
// **Validates: Requirements 2.6, 2.11, 2.12**
//
// Each case builds the index of one Cloud_Connection from generated `hall` parts, as the
// State_Sync hands them to `SearchService.apply` (`search-service.ts`, "Currency"): the index
// first loads the Cloud_Connection's state before any Data_Hall exists, then receives one update
// whose `hall` parts add every generated entity and Component. The items are Hosts and
// Fixture_Appliances (whose `serial` is a search field) in three Data_Halls, and Fixture_Ports
// (whose `mac` is a search field) on them, with provider identifiers unique across entities and
// Components (one key space, hall-model Req 2.7). Up to 360 items are drawn, mostly more than 100,
// with names, identifiers, and search-field values that contain the term in changed case, equal
// it, or do not contain it, so that a term matches several pages of records, some records equal
// the term, and records tie on folded name and folded identifier and differ only by key. The
// request's current Data_Hall is one of the three, a Data_Hall that holds nothing, or none.
//
// The first test pages through a fixed index. The second applies, between any two page requests,
// one generated update: entities and Components added, removed, renamed, given other search-field
// values, moved to another Data_Hall with their Components, every item of a Data_Hall dropped
// with the Data_Hall, and items sent again unchanged. Its `hall` parts are built from the model
// before and after the change, additions before removals as the wire contract orders them, with a
// `data-hall-list` part for each Data_Hall left empty.
//
// The oracle is the test's own model of the index: the records, their match of the term through
// `foldForSearch` (whose case folding the unit tests cover), and the sort key of hall-view
// Requirement 2, criterion 10, compared by the test's own comparison. Every page, before or after
// a change, must hold exactly the first 100 matches of the index at the request that are after
// the request's cursor, the total of all matches of that index, and a `nextCursor` exactly when
// more matches follow, equal to the sort key of the page's last record. On top of that the test
// checks the two halves of the property directly.
import {
  COMPUTE_KINDS,
  type DataHallId,
  type EntityKey,
  type HallChange,
  SEARCH_PAGE_SIZE,
  type SearchCursor,
  type SearchResponse,
  type StateSyncPart,
  type WireComponent,
  type WireEntity,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { CONNECTION, ck, component, ek, entity, worldOf } from "../../test/support/sync-hall.js";
import { dataHallId } from "../core/keys.js";
import { foldForSearch, SearchService } from "./search-service.js";

/** The state that the index loads first: the Cloud_Connection before any Data_Hall exists. */
const STATE = worldOf();
/** The Data_Halls that hold items; the Data_Hall after them holds nothing. */
const HALL_COUNT = 3;
/** A bound on the pages of one case, far above what a case can need. */
const MAX_PAGES = 50;
/** `npm test` runs every test file in parallel, past Vitest's default of 5 seconds. */
const TEST_TIMEOUT_MS = 120_000;

function hallId(hall: number): DataHallId {
  return dataHallId(CONNECTION, `region-${hall + 1}`);
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// The model of the index
// ---------------------------------------------------------------------------------------------

interface EntityItem {
  readonly providerId: string;
  /** A Fixture_Appliance, whose `serial` is a search field, or else a Host, which has none. */
  readonly appliance: boolean;
  name: string;
  hall: number;
  /** The `serial` of a Fixture_Appliance; always undefined for a Host. */
  field: string | undefined;
}

interface ComponentItem {
  readonly providerId: string;
  /** The provider identifier of the Component's entity, whose Data_Hall the Component is in. */
  readonly owner: string;
  name: string;
  /** The `mac` of the Fixture_Port. */
  field: string | undefined;
}

interface Model {
  readonly entities: Map<string, EntityItem>;
  readonly components: Map<string, ComponentItem>;
}

function emptyModel(): Model {
  return { entities: new Map(), components: new Map() };
}

function cloneModel(model: Model): Model {
  return {
    entities: new Map([...model.entities].map(([key, item]) => [key, { ...item }])),
    components: new Map([...model.components].map(([key, item]) => [key, { ...item }])),
  };
}

function hallOf(model: Model, item: ComponentItem): number {
  const owner = model.entities.get(item.owner);
  if (owner === undefined) {
    throw new Error(`The Component ${item.providerId} has no entity ${item.owner}`);
  }
  return owner.hall;
}

/** One record as the oracle sees it: what its sort key and its match are made of. */
interface OracleRecord {
  readonly key: EntityKey;
  readonly hall: DataHallId;
  readonly name: string;
  readonly providerId: string;
  /** The name, the identifier, and the search-field value, where the item has one. */
  readonly texts: readonly string[];
}

function recordsOf(model: Model): Map<string, OracleRecord> {
  const records = new Map<string, OracleRecord>();
  for (const item of model.entities.values()) {
    records.set(ek(item.providerId), {
      key: ek(item.providerId),
      hall: hallId(item.hall),
      name: item.name,
      providerId: item.providerId,
      texts: [item.name, item.providerId, ...(item.field === undefined ? [] : [item.field])],
    });
  }
  for (const item of model.components.values()) {
    // Entity and Component keys share one key space, as the provider identifiers are unique.
    records.set(ek(item.providerId), {
      key: ek(item.providerId),
      hall: hallId(hallOf(model, item)),
      name: item.name,
      providerId: item.providerId,
      texts: [item.name, item.providerId, ...(item.field === undefined ? [] : [item.field])],
    });
  }
  return records;
}

/** Equal for a record that is unchanged between two snapshots of the index. */
function signature(record: OracleRecord): string {
  return JSON.stringify([record.hall, record.name, record.providerId, record.texts]);
}

function matches(record: OracleRecord, term: string): boolean {
  const folded = foldForSearch(term.trim());
  return folded.length > 0 && record.texts.some((text) => foldForSearch(text).includes(folded));
}

function sortKeyOf(
  record: OracleRecord,
  term: string,
  current: DataHallId | undefined,
): SearchCursor {
  const folded = foldForSearch(term.trim());
  return {
    equalsTerm: record.texts.some((text) => foldForSearch(text) === folded),
    inCurrentDataHall: record.hall === current,
    name: foldForSearch(record.name),
    providerId: foldForSearch(record.providerId),
    key: record.key,
  };
}

/** The order of hall-view Requirement 2, criterion 10, written apart from the Search_Service's. */
function compareKeys(a: SearchCursor, b: SearchCursor): number {
  if (a.equalsTerm !== b.equalsTerm) {
    return a.equalsTerm ? -1 : 1;
  }
  if (a.inCurrentDataHall !== b.inCurrentDataHall) {
    return a.inCurrentDataHall ? -1 : 1;
  }
  return (
    compareCodeUnits(a.name, b.name) ||
    compareCodeUnits(a.providerId, b.providerId) ||
    compareCodeUnits(a.key, b.key)
  );
}

interface Ranked {
  readonly record: OracleRecord;
  readonly sortKey: SearchCursor;
}

/** Every match of the term in the model, in the order of the sort keys. */
function orderedMatches(model: Model, term: string, current: DataHallId | undefined): Ranked[] {
  return [...recordsOf(model).values()]
    .filter((record) => matches(record, term))
    .map((record) => ({ record, sortKey: sortKeyOf(record, term, current) }))
    .sort((a, b) => compareKeys(a.sortKey, b.sortKey));
}

// ---------------------------------------------------------------------------------------------
// The hall parts
// ---------------------------------------------------------------------------------------------

function wireEntity(item: EntityItem): WireEntity {
  const base = entity(
    item.appliance ? FIXTURE_KINDS.appliance : COMPUTE_KINDS.host,
    item.providerId,
    {
      region: `region-${item.hall + 1}`,
    },
  );
  return {
    ...base,
    name: item.name,
    // `model` is no search field, so its value never makes a match.
    fields: item.field === undefined ? {} : { serial: item.field, model: "web" },
  };
}

function wireComponent(item: ComponentItem): WireComponent {
  return {
    ...component(FIXTURE_KINDS.port, item.providerId, item.owner),
    name: item.name,
    // `portState` is no search field.
    fields: item.field === undefined ? {} : { mac: item.field, portState: "web" },
  };
}

/**
 * The parts of the update that turns the index of `before` into that of `after`: per Data_Hall,
 * the added, changed, moved-in, and re-sent (`touched`) entities and Components, then the removed
 * and moved-out Components and entities; and the Data_Halls left empty.
 */
function partsBetween(before: Model, after: Model, touched: ReadonlySet<string>): StateSyncPart[] {
  const additions = new Map<number, HallChange[]>();
  const removals = new Map<number, HallChange[]>();
  const push = (changes: Map<number, HallChange[]>, hall: number, change: HallChange): void => {
    const list = changes.get(hall) ?? [];
    list.push(change);
    changes.set(hall, list);
  };
  for (const item of after.entities.values()) {
    const was = before.entities.get(item.providerId);
    if (
      was === undefined ||
      was.hall !== item.hall ||
      was.name !== item.name ||
      was.field !== item.field ||
      touched.has(item.providerId)
    ) {
      push(additions, item.hall, { change: "entity", entity: wireEntity(item) });
    }
  }
  for (const item of after.components.values()) {
    const was = before.components.get(item.providerId);
    const hall = hallOf(after, item);
    if (
      was === undefined ||
      hallOf(before, was) !== hall ||
      was.name !== item.name ||
      was.field !== item.field ||
      touched.has(item.providerId)
    ) {
      push(additions, hall, { change: "component", component: wireComponent(item) });
    }
  }
  for (const item of before.components.values()) {
    const now = after.components.get(item.providerId);
    const hall = hallOf(before, item);
    if (now === undefined || hallOf(after, now) !== hall) {
      push(removals, hall, { change: "component-removed", key: ck(item.providerId) });
    }
  }
  for (const item of before.entities.values()) {
    const now = after.entities.get(item.providerId);
    if (now === undefined || now.hall !== item.hall) {
      push(removals, item.hall, { change: "entity-removed", key: ek(item.providerId) });
    }
  }
  const parts: StateSyncPart[] = [];
  for (let hall = 0; hall < HALL_COUNT; hall += 1) {
    const changes = [...(additions.get(hall) ?? []), ...(removals.get(hall) ?? [])];
    if (changes.length > 0) {
      parts.push({
        kind: "hall",
        dataHall: hallId(hall),
        changes,
        associations: { added: [], removed: [] },
      });
    }
  }
  const hallsOf = (model: Model): Set<number> =>
    new Set([...model.entities.values()].map(({ hall }) => hall));
  const remaining = hallsOf(after);
  const emptied = [...hallsOf(before)].filter((hall) => !remaining.has(hall)).sort();
  if (emptied.length > 0) {
    parts.push({ kind: "data-hall-list", added: [], removed: emptied.map(hallId), changed: [] });
  }
  return parts;
}

function applyParts(service: SearchService, parts: StateSyncPart[]): void {
  if (parts.length > 0) {
    service.apply({ update: { connectionId: CONNECTION, parts }, state: STATE });
  }
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

function weighted<T>(...options: readonly [fc.Arbitrary<T>, number][]): fc.Arbitrary<T> {
  return fc.oneof(...options.map(([arbitrary, weight]) => ({ arbitrary, weight })));
}

/** Names that equal the term, contain it in another case, or do not contain it. */
const arbName: fc.Arbitrary<string> = weighted<string>(
  [fc.constantFrom("web", "WEB", "Web"), 2],
  [fc.nat({ max: 12 }).map((n) => `web-${n}`), 4],
  [fc.nat({ max: 12 }).map((n) => `WEB-${n}`), 2],
  [fc.nat({ max: 12 }).map((n) => `A-Web-${n}`), 3],
  [fc.nat({ max: 12 }).map((n) => `node-${n}`), 3],
);

/** Search-field values, which can equal the term and so put a record first. */
const arbField: fc.Arbitrary<string | undefined> = fc.option(
  fc.constantFrom("web", "WEB", "x-web-1", "Web-9", "zzz"),
  { nil: undefined },
);

/** Identifiers whose folded forms repeat ("web-3", "WEB-3"), so records tie up to their keys. */
const arbProviderId: fc.Arbitrary<string> = fc
  .tuple(fc.constantFrom("web", "WEB", "id", "ID"), fc.nat({ max: 400 }))
  .map(([prefix, n]) => `${prefix}-${n}`);

interface ItemSpec {
  readonly providerId: string;
  readonly component: boolean;
  readonly name: string;
  readonly hall: number;
  readonly appliance: boolean;
  readonly field: string | undefined;
  /** Picks the entity of a Component among the entities. */
  readonly owner: number;
}

const arbItemSpec: fc.Arbitrary<ItemSpec> = fc.record({
  providerId: arbProviderId,
  component: fc.nat({ max: 3 }).map((n) => n === 0),
  name: arbName,
  hall: fc.nat({ max: HALL_COUNT - 1 }),
  appliance: fc.boolean(),
  field: arbField,
  owner: fc.nat({ max: 0xffff }),
});

/** Mostly more than one page of items, so that most terms match several pages. */
const arbItems: fc.Arbitrary<ItemSpec[]> = weighted<number>(
  [fc.integer({ min: 0, max: 100 }), 1],
  [fc.integer({ min: 101, max: 360 }), 4],
).chain((count) =>
  fc.uniqueArray(arbItemSpec, {
    minLength: count,
    maxLength: count,
    selector: ({ providerId }) => providerId,
  }),
);

function modelOf(specs: readonly ItemSpec[]): Model {
  const model = emptyModel();
  const entities = specs.filter((spec) => !spec.component);
  for (const spec of entities) {
    model.entities.set(spec.providerId, {
      providerId: spec.providerId,
      appliance: spec.appliance,
      name: spec.name,
      hall: spec.hall,
      field: spec.appliance ? spec.field : undefined,
    });
  }
  for (const spec of specs) {
    const owner = entities[spec.owner % Math.max(entities.length, 1)];
    if (spec.component && owner !== undefined) {
      model.components.set(spec.providerId, {
        providerId: spec.providerId,
        owner: owner.providerId,
        name: spec.name,
        field: spec.field,
      });
    }
  }
  return model;
}

const OP_KINDS = [
  "add-entity",
  "add-component",
  "remove-entity",
  "remove-component",
  "rename",
  "set-field",
  "move-hall",
  "drop-hall",
  "touch",
] as const;

type OpKind = (typeof OP_KINDS)[number];

interface Op {
  readonly kind: OpKind;
  readonly pick: number;
  readonly name: string;
  readonly field: string | undefined;
  readonly hall: number;
  readonly prefix: string;
  readonly appliance: boolean;
}

const arbOpKind: fc.Arbitrary<OpKind> = weighted<OpKind>(
  [fc.constant("add-entity"), 3],
  [fc.constant("add-component"), 2],
  [fc.constant("remove-entity"), 3],
  [fc.constant("remove-component"), 2],
  [fc.constant("rename"), 4],
  [fc.constant("set-field"), 3],
  [fc.constant("move-hall"), 3],
  [fc.constant("drop-hall"), 1],
  [fc.constant("touch"), 2],
);

const arbOp: fc.Arbitrary<Op> = fc.record({
  kind: arbOpKind,
  pick: fc.nat({ max: 0xffff }),
  name: arbName,
  field: arbField,
  hall: fc.nat({ max: HALL_COUNT - 1 }),
  prefix: fc.constantFrom("web", "WEB", "id"),
  appliance: fc.boolean(),
});

interface PagingCase {
  readonly items: readonly ItemSpec[];
  readonly term: string;
  /** The current Data_Hall of the requests: one that holds items, `HALL_COUNT` for an empty one. */
  readonly current: number | undefined;
  /** The update applied before the second, third, ... page request. */
  readonly changes: readonly (readonly Op[])[];
}

const arbTerm = fc.constantFrom("web", "WEB", " Web\t");
const arbCurrent = fc.option(fc.nat({ max: HALL_COUNT }), { nil: undefined });

const arbFixedCase: fc.Arbitrary<PagingCase> = fc.record({
  items: arbItems,
  term: arbTerm,
  current: arbCurrent,
  changes: fc.constant([]),
});

const arbChangingCase: fc.Arbitrary<PagingCase> = fc.record({
  items: arbItems,
  term: arbTerm,
  current: arbCurrent,
  changes: fc.array(fc.array(arbOp, { maxLength: 10 }), { minLength: 1, maxLength: 6 }),
});

function removeEntity(model: Model, providerId: string): void {
  model.entities.delete(providerId);
  for (const item of [...model.components.values()]) {
    if (item.owner === providerId) {
      model.components.delete(item.providerId);
    }
  }
}

function picked<T>(items: readonly T[], pick: number): T | undefined {
  return items.length === 0 ? undefined : items[pick % items.length];
}

/** Applies one operation to the model in place. */
function applyOp(model: Model, op: Op, touched: Set<string>, fresh: () => string): void {
  const entities = [...model.entities.values()];
  const components = [...model.components.values()];
  const items: (EntityItem | ComponentItem)[] = [...entities, ...components];
  switch (op.kind) {
    case "add-entity": {
      const providerId = `${op.prefix}-new-${fresh()}`;
      model.entities.set(providerId, {
        providerId,
        appliance: op.appliance,
        name: op.name,
        hall: op.hall,
        field: op.appliance ? op.field : undefined,
      });
      break;
    }
    case "add-component": {
      const owner = picked(entities, op.pick);
      if (owner !== undefined) {
        const providerId = `${op.prefix}-new-${fresh()}`;
        model.components.set(providerId, {
          providerId,
          owner: owner.providerId,
          name: op.name,
          field: op.field,
        });
      }
      break;
    }
    case "remove-entity": {
      const item = picked(entities, op.pick);
      if (item !== undefined) {
        removeEntity(model, item.providerId);
      }
      break;
    }
    case "remove-component": {
      const item = picked(components, op.pick);
      if (item !== undefined) {
        model.components.delete(item.providerId);
      }
      break;
    }
    case "rename": {
      const item = picked(items, op.pick);
      if (item !== undefined) {
        item.name = op.name;
      }
      break;
    }
    case "set-field": {
      const item = picked(items, op.pick);
      if (item !== undefined && ("owner" in item || item.appliance)) {
        item.field = op.field;
      }
      break;
    }
    case "move-hall": {
      const item = picked(entities, op.pick);
      if (item !== undefined) {
        item.hall = op.hall;
      }
      break;
    }
    case "drop-hall":
      for (const item of entities) {
        if (item.hall === op.hall) {
          removeEntity(model, item.providerId);
        }
      }
      break;
    case "touch": {
      const item = picked(items, op.pick);
      if (item !== undefined) {
        touched.add(item.providerId);
      }
      break;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Running a case
// ---------------------------------------------------------------------------------------------

/** One page request: the model of the index when it was made, its cursor, and its page. */
interface Request {
  readonly model: Model;
  readonly after: SearchCursor | undefined;
  readonly page: SearchResponse;
  /** Whether an update reached the index after the previous request and before this one. */
  readonly changed: boolean;
  readonly droppedHall: boolean;
}

/** A page must hold exactly the first 100 matches after its cursor of the index at its request. */
function checkPage(
  page: SearchResponse,
  ranked: readonly Ranked[],
  after: SearchCursor | undefined,
) {
  const tail =
    after === undefined ? ranked : ranked.filter((r) => compareKeys(r.sortKey, after) > 0);
  const expected = tail.slice(0, SEARCH_PAGE_SIZE);
  expect(page.results.length).toBeLessThanOrEqual(SEARCH_PAGE_SIZE);
  expect(page.results.map(({ key }) => key)).toEqual(expected.map(({ record }) => record.key));
  expect(page.total).toBe(ranked.length);
  if (tail.length > SEARCH_PAGE_SIZE) {
    expect(page.nextCursor).toEqual(expected.at(-1)?.sortKey);
  } else {
    expect(page.nextCursor).toBeUndefined();
  }
}

/** Indexes the case's items, then requests pages through the cursors, with the case's updates between. */
function run(c: PagingCase): Request[] {
  const service = new SearchService(STATE.settings.registry);
  service.load(STATE);
  let model = modelOf(c.items);
  applyParts(service, partsBetween(emptyModel(), model, new Set()));
  expect(service.records()).toHaveLength(recordsOf(model).size);

  const current = c.current === undefined ? undefined : hallId(c.current);
  let counter = 0;
  const fresh = (): string => {
    counter += 1;
    return String(counter);
  };
  const requests: Request[] = [];
  let after: SearchCursor | undefined;
  for (let index = 0; index < MAX_PAGES; index += 1) {
    let changed = false;
    let droppedHall = false;
    const ops = index === 0 ? undefined : c.changes[index - 1];
    if (ops !== undefined) {
      const next = cloneModel(model);
      const touched = new Set<string>();
      for (const op of ops) {
        applyOp(next, op, touched, fresh);
      }
      const parts = partsBetween(model, next, touched);
      applyParts(service, parts);
      changed = parts.length > 0;
      droppedHall = parts.some((part) => part.kind === "data-hall-list");
      model = next;
    }
    const page = service.searchPage({ term: c.term, currentDataHall: current, after });
    checkPage(page, orderedMatches(model, c.term, current), after);
    requests.push({ model, after, page, changed, droppedHall });
    if (page.nextCursor === undefined) {
      return requests;
    }
    after = page.nextCursor;
  }
  throw new Error(`More than ${MAX_PAGES} pages`);
}

function keysOn(page: SearchResponse): Set<string> {
  return new Set(page.results.map(({ key }) => key));
}

/**
 * The second half of the property for each two consecutive requests, recording in `labels` what
 * the pair exercised: a record present and unchanged in both snapshots is not on both pages, and
 * is on the page whose cursor interval holds its sort key, or past the later page.
 */
function checkPairs(c: PagingCase, requests: readonly Request[], labels?: Set<string>): void {
  const current = c.current === undefined ? undefined : hallId(c.current);
  for (let index = 0; index + 1 < requests.length; index += 1) {
    const before = requests[index] as Request;
    const later = requests[index + 1] as Request;
    const cursor = later.after;
    if (cursor === undefined) {
      throw new Error("A page after the first has no cursor");
    }
    const beforeRecords = recordsOf(before.model);
    const afterRecords = recordsOf(later.model);
    const onBefore = keysOn(before.page);
    const onLater = keysOn(later.page);
    for (const [key, record] of beforeRecords) {
      const now = afterRecords.get(key);
      if (now === undefined) {
        if (
          matches(record, c.term) &&
          compareKeys(sortKeyOf(record, c.term, current), cursor) > 0
        ) {
          labels?.add("removed-after-cursor");
        }
        continue;
      }
      if (signature(now) !== signature(record)) {
        const was =
          matches(record, c.term) && compareKeys(sortKeyOf(record, c.term, current), cursor) > 0;
        const is = matches(now, c.term) && compareKeys(sortKeyOf(now, c.term, current), cursor) > 0;
        if (matches(record, c.term) && matches(now, c.term) && was !== is) {
          labels?.add("changed-record-crossed-cursor");
        }
        continue;
      }
      if (!matches(record, c.term)) {
        continue;
      }
      const sortKey = sortKeyOf(record, c.term, current);
      expect(onBefore.has(key) && onLater.has(key), `${key} returned on both pages`).toBe(false);
      if (compareKeys(sortKey, cursor) > 0) {
        // After the cursor: on the later page, or after that page's own cursor.
        const next = later.page.nextCursor;
        const past = next !== undefined && compareKeys(sortKey, next) > 0;
        expect(onLater.has(key) || past, `${key} skipped after the cursor`).toBe(true);
        if (later.changed && onLater.has(key)) {
          labels?.add("unchanged-found-after-change");
        }
      } else {
        // At or before the cursor: on the earlier page, or before that page's own cursor.
        const previous = before.after;
        const earlier = previous !== undefined && compareKeys(sortKey, previous) <= 0;
        expect(onBefore.has(key) || earlier, `${key} skipped before the cursor`).toBe(true);
      }
    }
    for (const [key, record] of afterRecords) {
      if (
        !beforeRecords.has(key) &&
        matches(record, c.term) &&
        compareKeys(sortKeyOf(record, c.term, current), cursor) <= 0
      ) {
        labels?.add("added-before-cursor");
      }
    }
  }

  // Over the whole run: a record unchanged in every snapshot is returned exactly once.
  const counts = new Map<string, number>();
  for (const { page } of requests) {
    for (const { key } of page.results) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const snapshots = requests.map(({ model }) => recordsOf(model));
  for (const [key, record] of snapshots[0] ?? new Map<string, OracleRecord>()) {
    const stable = snapshots.every((records) => {
      const other = records.get(key);
      return other !== undefined && signature(other) === signature(record);
    });
    if (stable && matches(record, c.term)) {
      expect(counts.get(key), `${key} over the whole run`).toBe(1);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-view, Property 7: Search keyset paging partitions the ordered matches (backend)", () => {
  it(
    "pages a fixed index into disjoint pages of 100 that in order make up all ordered matches, with the total of all matches",
    () => {
      fc.assert(
        fc.property(arbFixedCase, (c) => {
          const requests = run(c);
          const model = requests[0]?.model ?? emptyModel();
          const current = c.current === undefined ? undefined : hallId(c.current);
          const ordered = orderedMatches(model, c.term, current).map(({ record }) => record.key);
          const returned = requests.flatMap(({ page }) => page.results.map(({ key }) => key));
          expect(returned).toEqual(ordered);
          expect(new Set(returned).size).toBe(returned.length);
          expect(requests).toHaveLength(Math.max(1, Math.ceil(ordered.length / SEARCH_PAGE_SIZE)));
          for (const { page } of requests) {
            expect(page.total).toBe(ordered.length);
          }
          // Requirement 2, criterion 12: fewer results than the total exactly while a cursor remains.
          let shown = 0;
          for (const { page } of requests) {
            shown += page.results.length;
            expect(page.nextCursor !== undefined).toBe(shown < page.total);
          }
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "neither repeats nor skips a record that is unchanged across an index change between two page requests",
    () => {
      fc.assert(
        fc.property(arbChangingCase, (c) => {
          checkPairs(c, run(c));
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates several pages, changes across the cursor, ties, equal terms, and dropped Data_Halls",
    () => {
      const seen = new Set<string>();
      for (const c of fc.sample(arbChangingCase, { numRuns: 100, seed: 7_007 })) {
        const requests = run(c);
        checkPairs(c, requests, seen);
        const current = c.current === undefined ? undefined : hallId(c.current);
        if (requests.length >= 3) {
          seen.add("three-or-more-pages");
        }
        if (requests.some(({ changed }) => changed)) {
          seen.add("change-between-requests");
        }
        if (requests.some(({ droppedHall }) => droppedHall)) {
          seen.add("data-hall-dropped");
        }
        const ranked = orderedMatches(requests[0]?.model ?? emptyModel(), c.term, current);
        if (ranked.length > SEARCH_PAGE_SIZE && ranked.some(({ sortKey }) => sortKey.equalsTerm)) {
          seen.add("equals-term-on-several-pages");
        }
        if (ranked.some(({ sortKey }) => sortKey.inCurrentDataHall)) {
          seen.add("current-data-hall-match");
        }
        ranked.forEach(({ sortKey }, index) => {
          const next = ranked[index + 1]?.sortKey;
          if (
            next !== undefined &&
            next.name === sortKey.name &&
            next.providerId === sortKey.providerId
          ) {
            seen.add("tie-up-to-key");
          }
        });
      }
      for (const label of [
        "three-or-more-pages",
        "change-between-requests",
        "data-hall-dropped",
        "equals-term-on-several-pages",
        "current-data-hall-match",
        "tie-up-to-key",
        "removed-after-cursor",
        "added-before-cursor",
        "changed-record-crossed-cursor",
        "unchanged-found-after-change",
      ]) {
        expect(seen, label).toContain(label);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
