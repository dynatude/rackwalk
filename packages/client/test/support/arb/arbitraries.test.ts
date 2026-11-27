// Self-checks of the client arbitraries and the test-only diff (hall-view tasks.md, task 3.3):
// the sets of public declarations hold the Compute_Extension's part and the declared variety,
// the generated Layouts and states are valid and their references resolve (or, in the dangling
// variant, do not), and the diff between two states names each changed record, in the
// contract's change order, and nothing when the states are equal.
import {
  COMPUTE_KINDS,
  type EntityKey,
  type HallPart,
  type ItemKey,
  type LayoutAndState,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  changeRank,
  diffLayoutAndState,
  type HallTables,
  relationKey,
  sameJson,
  tablesOf,
} from "../state-diff.js";
import {
  arbPublicDeclarations,
  COMPUTE_PUBLIC_DECLARATION,
  entityKindInfo,
  equipmentKindInfo,
  type PublicDeclarationSet,
} from "./declarations.js";
import {
  arbDisplayedState,
  arbLayoutAndState,
  danglingReferences,
  MAX_RACKS_PER_ROW,
} from "./hall-state.js";
import { arbStateSequence } from "./state-sequence.js";

const SAMPLE = { numRuns: 300, seed: 20_261_127 };

const arbCase = (dangling: boolean) =>
  arbPublicDeclarations().chain((set) =>
    arbLayoutAndState(set, { dangling }).map((state) => ({ set, state })),
  );

/** The structural problems of a generated Layout and state; empty for a valid one. */
function layoutProblems(set: PublicDeclarationSet, state: LayoutAndState): string[] {
  const problems: string[] = [];
  const entities = new Map(state.entities.map((e) => [e.key, e]));
  const placedRow = new Map<string, string | null>();
  state.dataHall.rows.forEach((row, r) => {
    if (row.position !== r + 1) problems.push(`row ${row.id} at position ${row.position}`);
    if (row.racks.length > MAX_RACKS_PER_ROW) problems.push(`row ${row.id} too long`);
    row.racks.forEach((rack, k) => {
      if (rack.position !== k + 1) problems.push(`rack ${rack.id} at position ${rack.position}`);
      const used = new Set<number>();
      for (const p of rack.placements) {
        const eq = equipmentKindInfo(set, p.equipmentKind);
        if (eq?.rackKind !== rack.rackKind) problems.push(`${p.entityKey} in wrong Rack_Kind`);
        if (p.slotSpan !== eq?.height) problems.push(`${p.entityKey} spans ${p.slotSpan}`);
        if (p.firstSlot < 1 || p.firstSlot + p.slotSpan - 1 > rack.slotCount) {
          problems.push(`${p.entityKey} outside its Rack`);
        }
        for (let slot = p.firstSlot; slot < p.firstSlot + p.slotSpan; slot += 1) {
          if (used.has(slot)) problems.push(`${p.entityKey} overlaps at slot ${slot}`);
          used.add(slot);
        }
        if (placedRow.has(p.entityKey)) problems.push(`${p.entityKey} placed twice`);
        placedRow.set(p.entityKey, row.availabilityZone);
      }
    });
  });
  for (const e of state.entities) {
    const hasEquipment = entityKindInfo(set, e.kind)?.equipmentKind !== undefined;
    if (hasEquipment !== placedRow.has(e.key)) problems.push(`${e.key} placement`);
    if (hasEquipment) {
      const zone = e.availabilityZone === "none" ? null : e.availabilityZone;
      if (placedRow.get(e.key) !== zone) problems.push(`${e.key} in a Row of another zone`);
    }
  }
  for (const c of state.components) {
    const owner = entities.get(c.entityKey);
    const ownerEquipment = owner && entityKindInfo(set, owner.kind)?.equipmentKind;
    const ck = set.structure.componentKinds.find((info) => info.name === c.kind);
    if (ownerEquipment === undefined || !ck?.equipmentKinds.includes(ownerEquipment)) {
      problems.push(`${c.key} on an entity of another kind`);
    }
    if (ck?.panelFace !== c.panelFace) problems.push(`${c.key} on the wrong face`);
  }
  for (const rel of state.associations) {
    if (rel.associationKind === COMPUTE_KINDS.hostingAssociation) {
      const vm = entities.get(rel.keys[0] as EntityKey);
      const host = entities.get(rel.keys[1] as EntityKey);
      if (vm?.kind !== COMPUTE_KINDS.vm || host?.kind !== COMPUTE_KINDS.host) {
        problems.push(`Hosting_Association ${relationKey(rel)} between other kinds`);
      } else if (vm.availabilityZone !== host.availabilityZone) {
        problems.push(`Hosting_Association ${relationKey(rel)} across zones`);
      }
    }
  }
  // Exactly one Health_State for each Row, Rack, placement, entity, Component, and Link.
  const tables = tablesOf(state);
  const same = (a: Iterable<string>, b: Iterable<string>) => sameJson([...a].sort(), [...b].sort());
  if (!same(tables.rows.keys(), tables.rowHealth.keys())) problems.push("Row health");
  if (!same(tables.racks.keys(), tables.rackHealth.keys())) problems.push("Rack health");
  if (!same(tables.placements.keys(), tables.equipmentHealth.keys())) {
    problems.push("Equipment health");
  }
  const items: ItemKey[] = [
    ...tables.entities.keys(),
    ...tables.components.keys(),
    ...tables.links.keys(),
  ];
  if (!same(items, tables.itemHealth.keys())) problems.push("item health");
  return problems;
}

/** Applies a part to the tables of a state as the contract defines each change. */
function applyToTables(tables: HallTables, part: HallPart): void {
  for (const change of part.changes) {
    switch (change.change) {
      case "row":
        tables.rows.set(change.row.id, change.row);
        break;
      case "row-removed":
        tables.rows.delete(change.id);
        tables.rowHealth.delete(change.id);
        break;
      case "rack":
        tables.racks.set(change.rack.id, change.rack);
        break;
      case "rack-removed":
        tables.racks.delete(change.id);
        tables.rackHealth.delete(change.id);
        break;
      case "entity":
        tables.entities.set(change.entity.key, change.entity);
        break;
      case "entity-removed":
        tables.entities.delete(change.key);
        tables.itemHealth.delete(change.key);
        break;
      case "placement":
        tables.placements.set(change.placement.entityKey, change.placement);
        break;
      case "placement-removed":
        tables.placements.delete(change.entityKey);
        tables.equipmentHealth.delete(change.entityKey);
        break;
      case "component":
        tables.components.set(change.component.key, change.component);
        break;
      case "component-removed":
        tables.components.delete(change.key);
        tables.itemHealth.delete(change.key);
        break;
      case "link":
        tables.links.set(change.link.key, change.link);
        break;
      case "link-removed":
        tables.links.delete(change.key);
        tables.itemHealth.delete(change.key);
        break;
      case "data-hall-health":
        tables.dataHallHealth = change.health;
        break;
      case "row-health":
        tables.rowHealth.set(change.id, change.health);
        break;
      case "rack-health":
        tables.rackHealth.set(change.id, change.health);
        break;
      case "equipment-health":
        tables.equipmentHealth.set(change.entityKey, change.health);
        break;
      case "item-health":
        tables.itemHealth.set(change.key, change.health);
        break;
      case "connection-status":
        tables.connectionStatus = change.status;
        break;
      case "capability-set":
        tables.capabilitySet = change.capabilitySet;
        break;
    }
  }
  for (const rel of part.associations.removed) tables.associations.delete(relationKey(rel));
  for (const rel of part.associations.added) tables.associations.set(relationKey(rel), rel);
}

/** The keys of the records of each table that differ between the two states. */
function changedRecords(before: HallTables, after: HallTables): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const tables = ["rows", "racks", "placements", "entities", "components", "links"] as const;
  for (const table of tables) {
    const was = before[table] as Map<string, unknown>;
    const is = after[table] as Map<string, unknown>;
    const keys = new Set<string>();
    for (const key of new Set([...was.keys(), ...is.keys()])) {
      if (!sameJson(was.get(key), is.get(key))) keys.add(key);
    }
    result.set(table, keys);
  }
  return result;
}

/** The keys of the records of each table that the part adds, replaces, or removes. */
function namedRecords(part: HallPart): Map<string, Set<string>> {
  const named = new Map<string, Set<string>>(
    ["rows", "racks", "placements", "entities", "components", "links"].map((t) => [t, new Set()]),
  );
  const add = (table: string, key: string) => named.get(table)?.add(key);
  for (const change of part.changes) {
    switch (change.change) {
      case "row":
        add("rows", change.row.id);
        break;
      case "row-removed":
      case "rack-removed":
        add(change.change === "row-removed" ? "rows" : "racks", change.id);
        break;
      case "rack":
        add("racks", change.rack.id);
        break;
      case "placement":
        add("placements", change.placement.entityKey);
        break;
      case "placement-removed":
        add("placements", change.entityKey);
        break;
      case "entity":
        add("entities", change.entity.key);
        break;
      case "entity-removed":
        add("entities", change.key);
        break;
      case "component":
        add("components", change.component.key);
        break;
      case "component-removed":
        add("components", change.key);
        break;
      case "link":
        add("links", change.link.key);
        break;
      case "link-removed":
        add("links", change.key);
        break;
      default:
        break;
    }
  }
  return named;
}

describe("arbPublicDeclarations", () => {
  it("puts the Compute_Extension's public part first and keeps kind names unique", () => {
    fc.assert(
      fc.property(arbPublicDeclarations(), (set) => {
        expect(set.declarations[0]).toEqual(COMPUTE_PUBLIC_DECLARATION);
        const names = set.declarations.flatMap((d) => [
          ...d.entityKinds.map((k) => k.name),
          ...d.equipmentKinds.map((k) => k.name),
          ...d.rackKinds.map((k) => k.name),
          ...d.componentKinds.map((k) => k.name),
          ...d.linkKinds.map((k) => k.name),
          ...d.associationKinds.map((k) => k.name),
        ]);
        expect(new Set(names).size).toBe(names.length);
        // The structure names the kinds of the public parts and nothing else.
        const s = set.structure;
        const structureNames = [
          ...s.entityKinds,
          ...s.equipmentKinds,
          ...s.rackKinds,
          ...s.componentKinds,
          ...s.linkKinds,
          ...s.pairKinds,
          ...s.membershipKinds,
        ].map((k) => k.name);
        expect(structureNames.toSorted()).toEqual(names.toSorted());
      }),
    );
  });

  it("generates the declared variety", () => {
    const sets = fc.sample(arbPublicDeclarations(), SAMPLE);
    const decls = sets.flatMap((set) => set.declarations.slice(1));
    const components = decls.flatMap((d) => d.componentKinds);
    const fields = decls.flatMap((d) => [
      ...d.entityKinds.flatMap((k) => k.fields),
      ...d.componentKinds.flatMap((k) => k.fields),
      ...d.linkKinds.flatMap((k) => k.fields),
    ]);
    const facts = {
      front: components.some((c) => c.panelFace === "front"),
      rear: components.some((c) => c.panelFace === "rear"),
      counts: components.some((c) => c.countsTowardEquipment),
      doesNotCount: components.some((c) => !c.countsTowardEquipment),
      links: decls.some((d) => d.linkKinds.length > 0),
      pairs: decls.some((d) => d.associationKinds.some((a) => !a.membershipGroupEntityKind)),
      memberships: decls.some((d) => d.associationKinds.some((a) => a.membershipGroupEntityKind)),
      forDisplay: fields.some((f) => f.forDisplay === true),
      searchField: fields.some((f) => f.searchField === true),
      withViewLayer: decls.some((d) => d.viewLayer !== undefined),
      withoutViewLayer: decls.some((d) => d.viewLayer === undefined),
      tallEquipment: decls.some((d) => d.equipmentKinds.some((k) => k.height > 1)),
      onComputeEquipment: sets.some((set) =>
        set.structure.componentKinds.some((c) =>
          c.equipmentKinds.some(
            (k) => k === COMPUTE_KINDS.hostServer || k === COMPUTE_KINDS.vmServer,
          ),
        ),
      ),
    };
    expect(Object.entries(facts).filter(([, held]) => !held)).toEqual([]);
  });
});

describe("arbLayoutAndState", () => {
  it("is reproducible from its seed", () => {
    const arb = arbCase(false);
    expect(fc.sample(arb, { numRuns: 5, seed: 7 })).toEqual(
      fc.sample(arb, { numRuns: 5, seed: 7 }),
    );
  });

  it("builds valid Layouts whose references resolve", () => {
    fc.assert(
      fc.property(arbCase(false), ({ set, state }) => {
        expect(layoutProblems(set, state)).toEqual([]);
        expect(danglingReferences(state)).toEqual([]);
      }),
    );
  });

  it("leaves at least one reference unresolved in the dangling variant", () => {
    fc.assert(
      fc.property(arbCase(true), ({ state }) => {
        expect(danglingReferences(state).length).toBeGreaterThan(0);
      }),
    );
  });

  it("generates the variety that the reducer and selection properties need", () => {
    const cases = fc.sample(arbCase(false), SAMPLE);
    const rowOf = (state: LayoutAndState) => {
      const rows = new Map<string, string>();
      for (const row of state.dataHall.rows) {
        for (const rack of row.racks)
          for (const p of rack.placements) rows.set(p.entityKey, row.id);
      }
      return rows;
    };
    const facts = {
      withoutHostsOrVms: cases.some(({ state }) =>
        state.entities.every((e) => e.kind !== COMPUTE_KINDS.host && e.kind !== COMPUTE_KINDS.vm),
      ),
      hostingAssociations: cases.some(({ state }) =>
        state.associations.some((a) => a.associationKind === COMPUTE_KINDS.hostingAssociation),
      ),
      otherPairs: cases.some(({ state }) =>
        state.associations.some((a) => a.associationKind !== COMPUTE_KINDS.hostingAssociation),
      ),
      entitiesWithoutEquipment: cases.some(({ state }) =>
        state.entities.some((e) => e.availabilityZone === undefined),
      ),
      frontComponents: cases.some(({ state }) =>
        state.components.some((c) => c.panelFace === "front"),
      ),
      rearComponents: cases.some(({ state }) =>
        state.components.some((c) => c.panelFace === "rear"),
      ),
      memberships: cases.some(({ state }) =>
        [...state.entities, ...state.components, ...state.links].some(
          (m) => (m.groupEntities ?? []).length > 0,
        ),
      ),
      rowsWithoutZone: cases.some(({ state }) =>
        state.dataHall.rows.some((row) => row.availabilityZone === null),
      ),
      linksAcrossRows: cases.some(({ state }) => {
        const rows = rowOf(state);
        const owner = new Map(state.components.map((c) => [c.key, c.entityKey]));
        return state.links.some((l) => {
          const [a, b] = l.endpoints.map((end) => rows.get(owner.get(end) ?? ""));
          return a !== undefined && b !== undefined && a !== b;
        });
      }),
    };
    expect(Object.entries(facts).filter(([, held]) => !held)).toEqual([]);
  });
});

describe("arbDisplayedState", () => {
  it("builds displayed states of the generated Data_Halls", () => {
    fc.assert(
      fc.property(
        arbPublicDeclarations().chain((set) => arbDisplayedState(set)),
        (state) => {
          expect(state.version).toBe(0);
          for (const component of state.components.values()) {
            expect(state.entities.has(component.entityKey)).toBe(true);
          }
        },
      ),
    );
  });
});

describe("diffLayoutAndState", () => {
  it("yields an empty part from a state to itself", () => {
    fc.assert(
      fc.property(fc.boolean().chain(arbCase), ({ state }) => {
        const part = diffLayoutAndState(state, structuredClone(state));
        expect(part).toEqual({
          kind: "hall",
          dataHall: state.dataHall.id,
          changes: [],
          associations: { added: [], removed: [] },
        });
      }),
    );
  });

  it("names each changed record, in the contract's order, and takes each state to the next", () => {
    const arbSequence = fc
      .boolean()
      .chain((dangling) =>
        arbPublicDeclarations().chain((set) => arbStateSequence(set, { dangling })),
      );
    fc.assert(
      fc.property(arbSequence, ({ states, parts }) => {
        expect(parts.length).toBe(states.length - 1);
        parts.forEach((part, j) => {
          const before = states[j] as LayoutAndState;
          const after = states[j + 1] as LayoutAndState;
          const ranks = part.changes.map((c) => changeRank(c.change));
          expect(ranks).toEqual(ranks.toSorted((a, b) => a - b));
          expect(namedRecords(part)).toEqual(changedRecords(tablesOf(before), tablesOf(after)));
          const tables = tablesOf(before);
          applyToTables(tables, part);
          expect(tables).toEqual(tablesOf(after));
        });
      }),
    );
  });

  it("produces sequences that add, replace, and remove records", () => {
    const sequences = fc.sample(
      arbPublicDeclarations().chain((set) => arbStateSequence(set)),
      SAMPLE,
    );
    const kinds = new Set(
      sequences.flatMap((s) => s.parts.flatMap((p) => p.changes.map((c) => c.change))),
    );
    const relationships = sequences.some((s) =>
      s.parts.some((p) => p.associations.added.length > 0 || p.associations.removed.length > 0),
    );
    for (const kind of [
      "entity",
      "entity-removed",
      "placement",
      "placement-removed",
      "component",
      "component-removed",
      "link",
      "link-removed",
      "rack",
      "item-health",
      "equipment-health",
    ] as const) {
      expect(kinds).toContain(kind);
    }
    expect(relationships).toBe(true);
  });
});
