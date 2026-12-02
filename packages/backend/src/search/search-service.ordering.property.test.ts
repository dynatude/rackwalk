// Feature: hall-view, Property 6: Search matching and ordering (backend).
// For all sets of search records, search terms, and a current Data_Hall, the ordered matches the
// search route produces are exactly the records whose folded name, folded identifier, or a folded
// search-field value contains the folded trimmed term (and none for a term that is empty after
// trimming), ordered with every record whose folded name, identifier, or search-field value equals
// the folded term first, then the records in the current Data_Hall, then by folded name, then by
// folded identifier, then by record key, which makes the order total.
//
// **Validates: Requirements 2.6, 2.10**
//
// Each case is one Cloud_Connection's Inventory over three Regions (three Data_Halls) of Hosts,
// VMs, Fixture_Appliances, Fixture_Segments (without Equipment), and Fixture_Resources, with
// Fixture_Ports on the Hosts and Fixture_Appliances and Fixture_Interfaces on the VMs. Names,
// provider identifiers, and search-field values are short texts over a small alphabet with case
// pairs (a/A, s/S/ß, i/I/İ, σ/ς/Σ), so folded names and identifiers often tie and a term often
// equals a text; a provider identifier is unique among the Inventory's entities and Components
// (hall-model Req 2.7). A Fixture_Appliance also carries `model`, which is no search field, and a
// Fixture_Segment the number `segmentNumber`, which matches through its text. About one case in
// four holds more records than one page, so that the first page is the head of a longer order.
// The current Data_Hall is none, one of the three, or one that does not exist. A term is a whole
// text of a record, a part of one, or a random text, with its case changed and sometimes padded
// with white space, or a term that is blank.
//
// The index is loaded from the state after a full refresh of the Inventory (`applyRefresh`), as
// the State_Sync gives it. The oracle does not read the index: it builds the records from the
// generated items with the search fields that the fixture declarations mark, keeps those whose
// texts contain the term under `foldForSearch` (whose case folding the unit tests cover), puts
// them in four groups (equal and in the current Data_Hall, equal, in the current Data_Hall, the
// rest), and sorts each group by folded name, folded identifier, and key. The first page of
// `searchPage` must hold the first `SEARCH_PAGE_SIZE` records of that order, and its `total` must
// count them all. Following the cursors is hall-view Property 7.
//
// The coverage test counts, over a fixed-seed sample, that the cases reach blank terms, terms that
// match nothing, padded terms, equal texts ahead of a current-Data_Hall match, equality through a
// search field only, the current Data_Hall ahead of the others, ties on the folded name that the
// identifier decides, ties on both that the key decides, and more matches than one page.
import {
  COMPUTE_KINDS,
  type Component,
  type DataHallId,
  type Entity,
  type FieldValues,
  type KindName,
  type ProviderOrder,
  SEARCH_PAGE_SIZE,
  type SearchRecord,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import {
  CONNECTION,
  ck,
  component,
  ek,
  entity,
  inventoryOf,
  NOW,
  worldOf,
} from "../../test/support/sync-hall.js";
import { dataHallId } from "../core/keys.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { foldForSearch, SearchService } from "./search-service.js";

const ORDER: ProviderOrder = { basis: "sequence", value: 10 };
const REGIONS = ["region-1", "region-2", "region-3"] as const;
const ABSENT_HALL = dataHallId(CONNECTION, "region-9");
const ALPHABET = ["a", "A", "b", "B", "s", "S", "ß", "-", "1", "i", "I", "İ", "σ", "ς", "Σ"];

/**
 * Each case maps the Layout of up to a few hundred items, and `npm test` runs every test file in
 * parallel, past Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 180_000;

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const ENTITY_KINDS = ["host", "vm", "appliance", "segment", "resource"] as const;
type EntityChoice = (typeof ENTITY_KINDS)[number];

interface ItemSpec {
  readonly providerId: string;
  /** A Component where true, an entity otherwise. */
  readonly component: boolean;
  /** The entity kind, as an index into `ENTITY_KINDS`. */
  readonly kind: number;
  /** Whether the name is the provider identifier, so that the two tie. */
  readonly nameIsId: boolean;
  readonly name: string;
  readonly region: number;
  /** The value of the first search field, where the item has one. */
  readonly value: string | null;
  /** The value of a second search field, or of a field that is no search field. */
  readonly other: string;
  readonly number: number;
  /** Picks the entity of a Component among the entities that can hold it. */
  readonly parent: number;
}

type TermMode = "text" | "part" | "random" | "blank";

interface TermSpec {
  readonly mode: TermMode;
  readonly record: number;
  readonly text: number;
  readonly start: number;
  readonly length: number;
  readonly casing: number;
  readonly pad: number;
  readonly random: string;
}

interface OrderCase {
  readonly items: readonly ItemSpec[];
  readonly term: TermSpec;
  readonly currentDataHall: DataHallId | undefined;
}

function arbText(minLength: number, maxLength: number): fc.Arbitrary<string> {
  return fc
    .array(fc.constantFrom(...ALPHABET), { minLength, maxLength })
    .map((chars) => chars.join(""));
}

const arbItem: fc.Arbitrary<ItemSpec> = fc.record({
  providerId: arbText(1, 4),
  component: fc.nat({ max: 3 }).map((n) => n === 0),
  kind: fc.nat({ max: ENTITY_KINDS.length - 1 }),
  nameIsId: fc.boolean(),
  name: arbText(1, 4),
  region: fc.nat({ max: REGIONS.length - 1 }),
  value: fc.option(arbText(1, 4), { nil: null }),
  other: arbText(1, 4),
  number: fc.nat({ max: 20 }),
  parent: fc.nat(),
});

const arbTerm: fc.Arbitrary<TermSpec> = fc.record({
  mode: fc.oneof(
    { arbitrary: fc.constant<TermMode>("text"), weight: 3 },
    { arbitrary: fc.constant<TermMode>("part"), weight: 4 },
    { arbitrary: fc.constant<TermMode>("random"), weight: 2 },
    { arbitrary: fc.constant<TermMode>("blank"), weight: 1 },
  ),
  record: fc.nat(),
  text: fc.nat(),
  start: fc.nat(),
  length: fc.nat(),
  casing: fc.nat({ max: 3 }),
  pad: fc.nat({ max: 3 }),
  random: arbText(1, 3),
});

const arbCurrentDataHall: fc.Arbitrary<DataHallId | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom(...REGIONS.map((region) => dataHallId(CONNECTION, region))),
  fc.constant(ABSENT_HALL),
);

const arbCount: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.integer({ min: 0, max: 30 }), weight: 3 },
  { arbitrary: fc.integer({ min: 2 * SEARCH_PAGE_SIZE, max: 3 * SEARCH_PAGE_SIZE }), weight: 1 },
);

const arbCase: fc.Arbitrary<OrderCase> = arbCount.chain((count) =>
  fc.record({
    items: fc.uniqueArray(arbItem, {
      minLength: count,
      maxLength: count,
      selector: ({ providerId }) => providerId,
    }),
    term: arbTerm,
    currentDataHall: arbCurrentDataHall,
  }),
);

// ---------------------------------------------------------------------------------------------
// The Inventory and the oracle's records
// ---------------------------------------------------------------------------------------------

/** A record as the oracle sees it: its identity, Data_Hall, and the texts a term is matched on. */
interface OracleRecord {
  /** `${category}|${key}`, as `idOf` gives it for a record of the index. */
  readonly id: string;
  readonly key: string;
  readonly dataHall: DataHallId;
  readonly name: string;
  readonly providerId: string;
  /** The values of the search fields that the fixture declarations mark, as texts. */
  readonly searchTexts: readonly string[];
}

interface Built {
  readonly entities: readonly Entity[];
  readonly components: readonly Component[];
  readonly records: readonly OracleRecord[];
}

function idOf(record: SearchRecord): string {
  return `${record.category}|${record.key}`;
}

const ENTITY_KIND_NAMES: Record<EntityChoice, KindName> = {
  host: COMPUTE_KINDS.host,
  vm: COMPUTE_KINDS.vm,
  appliance: FIXTURE_KINDS.appliance,
  segment: FIXTURE_KINDS.segment,
  resource: FIXTURE_KINDS.resource,
};

/** The fields of an entity of the kind and, of them, the search-field values (fixture kinds). */
function entityFields(
  choice: EntityChoice,
  item: ItemSpec,
): { fields: FieldValues; search: string[] } {
  switch (choice) {
    case "appliance": {
      // `serial` and `managementAddress` are search fields; `model` is not.
      const fields: FieldValues = { model: item.other };
      const search: string[] = [];
      if (item.value !== null) {
        fields.serial = item.value;
        search.push(item.value);
      }
      if (item.number % 2 === 0) {
        fields.managementAddress = item.other;
        search.push(item.other);
      }
      return { fields, search };
    }
    case "segment":
      return { fields: { segmentNumber: item.number }, search: [String(item.number)] };
    case "resource":
      return item.value === null
        ? { fields: {}, search: [] }
        : { fields: { resourceType: item.value }, search: [item.value] };
    default:
      // The Compute_Extension's one search field is `tags`, which these Hosts and VMs do not report.
      return { fields: {}, search: [] };
  }
}

function build(items: readonly ItemSpec[]): Built {
  const entities: Entity[] = [];
  const components: Component[] = [];
  const records: OracleRecord[] = [];
  const portHolders: { providerId: string; dataHall: DataHallId }[] = [];
  const interfaceHolders: { providerId: string; dataHall: DataHallId }[] = [];
  for (const item of items) {
    if (item.component) {
      continue;
    }
    const choice = ENTITY_KINDS[item.kind] ?? "host";
    const region = REGIONS[item.region] ?? REGIONS[0];
    const name = item.nameIsId ? item.providerId : item.name;
    const base = entity(ENTITY_KIND_NAMES[choice], item.providerId, {
      region,
      zone: `zone-${region}`,
    });
    const { fields, search } = entityFields(choice, item);
    entities.push({ ...base, name, fields: { ...base.fields, ...fields } });
    const dataHall = dataHallId(CONNECTION, region);
    records.push({
      id: `entity|${ek(item.providerId)}`,
      key: ek(item.providerId),
      dataHall,
      name,
      providerId: item.providerId,
      searchTexts: search,
    });
    if (choice === "host" || choice === "appliance") {
      portHolders.push({ providerId: item.providerId, dataHall });
    } else if (choice === "vm") {
      interfaceHolders.push({ providerId: item.providerId, dataHall });
    }
  }
  for (const item of items) {
    if (!item.component) {
      continue;
    }
    // A Fixture_Port (search field `mac`) on a Host or Fixture_Appliance, or a Fixture_Interface
    // (search field `address`) on a VM.
    const port = item.kind % 2 === 0;
    const holders = port ? portHolders : interfaceHolders;
    const holder = holders[item.parent % Math.max(holders.length, 1)];
    if (holder === undefined) {
      continue;
    }
    const kind = port ? FIXTURE_KINDS.port : FIXTURE_KINDS.interface;
    const name = item.nameIsId ? item.providerId : item.name;
    const fields: FieldValues = {};
    if (item.value !== null) {
      fields[port ? "mac" : "address"] = item.value;
    }
    components.push({
      ...component(kind, item.providerId, holder.providerId),
      name,
      fields,
    });
    records.push({
      id: `component|${ck(item.providerId)}`,
      key: ck(item.providerId),
      dataHall: holder.dataHall,
      name,
      providerId: item.providerId,
      searchTexts: item.value === null ? [] : [item.value],
    });
  }
  return { entities, components, records };
}

function loadedService(built: Built): SearchService {
  const state = applyRefresh(
    worldOf(),
    { inventory: inventoryOf(built.entities, built.components), order: ORDER },
    NOW,
  );
  const service = new SearchService(state.settings.registry);
  service.load(state);
  return service;
}

// ---------------------------------------------------------------------------------------------
// Terms
// ---------------------------------------------------------------------------------------------

function textsOf(record: OracleRecord): string[] {
  return [record.name, record.providerId, ...record.searchTexts];
}

function swapCase(text: string): string {
  return [...text]
    .map((char) => (char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase()))
    .join("");
}

const BLANKS = ["", " ", "\t \n", "\u00a0\u3000"];
const PADS: readonly [string, string][] = [
  ["", ""],
  [" ", "\t"],
  ["\n ", " "],
  ["\u00a0", "\u3000"],
];

function termOf(spec: TermSpec, records: readonly OracleRecord[]): string {
  if (spec.mode === "blank") {
    return BLANKS[spec.casing] ?? "";
  }
  let core = spec.random;
  const record = records[spec.record % Math.max(records.length, 1)];
  if (spec.mode !== "random" && record !== undefined) {
    const texts = textsOf(record);
    const text = texts[spec.text % texts.length] ?? "";
    if (spec.mode === "text" || text.length === 0) {
      core = text;
    } else {
      const start = spec.start % text.length;
      core = text.slice(start, start + 1 + (spec.length % (text.length - start)));
    }
  }
  const cased = [core, core.toUpperCase(), core.toLowerCase(), swapCase(core)][spec.casing] ?? core;
  const [before, after] = PADS[spec.pad] ?? ["", ""];
  return `${before}${cased}${after}`;
}

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

interface Ranked {
  readonly record: OracleRecord;
  readonly equals: boolean;
  readonly current: boolean;
  /** Whether the record equals the term only through a search-field value. */
  readonly equalsByFieldOnly: boolean;
  readonly foldedName: string;
  readonly foldedProviderId: string;
}

function byCodeUnits(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/** Every matching record of the term, in the order of hall-view Requirement 2, criterion 10. */
function expectedOrder(
  records: readonly OracleRecord[],
  term: string,
  currentDataHall: DataHallId | undefined,
): Ranked[] {
  const folded = foldForSearch(term.trim());
  if (folded.length === 0) {
    return [];
  }
  // Equal and current, equal, current, neither.
  const groups: Ranked[][] = [[], [], [], []];
  for (const record of records) {
    const foldedName = foldForSearch(record.name);
    const foldedProviderId = foldForSearch(record.providerId);
    const foldedFields = record.searchTexts.map(foldForSearch);
    const all = [foldedName, foldedProviderId, ...foldedFields];
    if (!all.some((text) => text.includes(folded))) {
      continue;
    }
    const byNameOrId = foldedName === folded || foldedProviderId === folded;
    const byField = foldedFields.includes(folded);
    const equals = byNameOrId || byField;
    const current = record.dataHall === currentDataHall;
    const group = groups[(equals ? 0 : 2) + (current ? 0 : 1)];
    group?.push({
      record,
      equals,
      current,
      equalsByFieldOnly: byField && !byNameOrId,
      foldedName,
      foldedProviderId,
    });
  }
  return groups.flatMap((group) =>
    [...group].sort(
      (a, b) =>
        byCodeUnits(a.foldedName, b.foldedName) ||
        byCodeUnits(a.foldedProviderId, b.foldedProviderId) ||
        byCodeUnits(a.record.key, b.record.key),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

function labelsOf(orderCase: OrderCase): string[] {
  const { records } = build(orderCase.items);
  const term = termOf(orderCase.term, records);
  const order = expectedOrder(records, term, orderCase.currentDataHall);
  const labels: string[] = [];
  if (term.trim().length === 0) {
    labels.push("blank-term");
  } else if (order.length === 0) {
    labels.push("no-match");
  }
  if (term.length > 0 && term !== term.trim() && order.length > 0) {
    labels.push("padded-term-matches");
  }
  if (order.length > SEARCH_PAGE_SIZE) {
    labels.push("more-than-a-page");
  }
  if (order.some((r) => r.equals && !r.current) && order.some((r) => !r.equals && r.current)) {
    labels.push("equal-ahead-of-current");
  }
  if (order.some((r) => r.equalsByFieldOnly)) {
    labels.push("equal-through-search-field-only");
  }
  const contains = order.filter((r) => !r.equals);
  if (contains.some((r) => r.current) && contains.some((r) => !r.current)) {
    labels.push("current-ahead-of-others");
  }
  for (let i = 1; i < order.length; i += 1) {
    const a = order[i - 1] as Ranked;
    const b = order[i] as Ranked;
    if (a.equals !== b.equals || a.current !== b.current || a.foldedName !== b.foldedName) {
      continue;
    }
    labels.push(
      a.foldedProviderId === b.foldedProviderId
        ? "name-and-id-tie-key-decides"
        : "name-tie-id-decides",
    );
  }
  return labels;
}

describe("Feature: hall-view, Property 6: Search matching and ordering (backend)", () => {
  it(
    "gives exactly the matching records, equal texts first, then the current Data_Hall, then folded name, folded identifier, and key",
    () => {
      fc.assert(
        fc.property(arbCase, (orderCase) => {
          const built = build(orderCase.items);
          const service = loadedService(built);
          // The oracle's records are the index's records (hall-model Property 36 covers the rest).
          expect(service.records().map(idOf).sort(byCodeUnits)).toEqual(
            built.records.map(({ id }) => id).sort(byCodeUnits),
          );

          const term = termOf(orderCase.term, built.records);
          const expected = expectedOrder(built.records, term, orderCase.currentDataHall);
          const page = service.searchPage({ term, currentDataHall: orderCase.currentDataHall });

          expect(page.total, JSON.stringify(term)).toBe(expected.length);
          expect(page.results.map(idOf), JSON.stringify(term)).toEqual(
            expected.slice(0, SEARCH_PAGE_SIZE).map(({ record }) => record.id),
          );
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates blank, unmatched, and padded terms, equal texts, the current Data_Hall, ties that the identifier and the key decide, and more than a page",
    () => {
      const seen = new Set<string>();
      for (const orderCase of fc.sample(arbCase, { numRuns: 200, seed: 6_006 })) {
        for (const label of labelsOf(orderCase)) {
          seen.add(label);
        }
      }
      for (const label of [
        "blank-term",
        "no-match",
        "padded-term-matches",
        "more-than-a-page",
        "equal-ahead-of-current",
        "equal-through-search-field-only",
        "current-ahead-of-others",
        "name-tie-id-decides",
        "name-and-id-tie-key-decides",
      ]) {
        expect(seen, label).toContain(label);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
