// fast-check arbitraries for Link keys and sets of Links (hall-polish tasks.md, tasks 9.2 and 9.4;
// design.md, Properties 13 and 14).
//
// - `arbLinkKey` draws Link keys of one Cloud_Connection: short serial provider ids, as the
//   Simulated_Adapter gives, and arbitrary strings, including the empty string and characters
//   outside the Basic Multilingual Plane.
// - `arbLinkSet` draws a standalone Layout (`arbDataHallLayout`, 1 to 4 Rows) with Components on the
//   front and rear faces of its Equipment items and Links between them, some between two
//   Components in one Row and some between Components in different Rows. Every Link key is unique,
//   and no Link joins a Component to itself.
import type {
  ComponentKey,
  EntityKey,
  KindName,
  LayoutAndState,
  Link,
  LinkKey,
  PanelFace,
  RowId,
  WireComponent,
} from "@rackwalk/contract";
import fc from "fast-check";
import { arbDataHallLayout, standaloneLayoutAndState } from "./geometry.js";
import { CONNECTION_ID } from "./hall-state.js";

/** Link keys of the Cloud_Connection `CONNECTION_ID`. */
export const arbLinkKey: fc.Arbitrary<LinkKey> = fc
  .oneof(
    { weight: 3, arbitrary: fc.nat({ max: 100_000 }).map((n) => `l-${n}`) },
    { weight: 2, arbitrary: fc.string({ maxLength: 24 }) },
    { weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 24 }) },
  )
  .map((providerId) => `${CONNECTION_ID}:${providerId}` as LinkKey);

/** A Link of the test Link_Kind `Cable` between two Components. */
export function cableLink(key: LinkKey, a: ComponentKey, b: ComponentKey): Link {
  return {
    key,
    providerId: key.slice(CONNECTION_ID.length + 1),
    kind: "Cable" as KindName,
    endpoints: [a, b],
    healthSignals: [],
    fields: {},
  };
}

/** A set of Links over a Layout, with the Components that the Links may join. */
export interface LinkSetCase {
  /** The Layout and state, with the Components and the Links. */
  response: LayoutAndState;
  /** Every Component of the response, in the order of `response.components`. */
  components: readonly ComponentKey[];
  /** The Row of the Equipment of each Component. */
  rowOf: ReadonlyMap<ComponentKey, RowId>;
}

interface LinkSpec {
  key: LinkKey;
  a: number;
  sameRow: boolean;
  b: number;
}

/** The Components of a response's Equipment items: up to 4 per item, each front or rear. */
function withComponents(response: LayoutAndState): fc.Arbitrary<LinkSetCase> {
  const owners: { entityKey: EntityKey; row: RowId }[] = [];
  for (const row of response.dataHall.rows) {
    for (const rack of row.racks) {
      for (const p of rack.placements) owners.push({ entityKey: p.entityKey, row: row.id });
    }
  }
  const faces = fc.array(fc.constantFrom<PanelFace>("front", "rear"), { maxLength: 4 });
  return fc.array(faces, { minLength: owners.length, maxLength: owners.length }).map((perOwner) => {
    const components: WireComponent[] = [];
    const rowOf = new Map<ComponentKey, RowId>();
    perOwner.forEach((list, i) => {
      const owner = owners[i];
      if (owner === undefined) return;
      list.forEach((panelFace, j) => {
        const providerId = `c-${i}-${j}`;
        const key = `${CONNECTION_ID}:${providerId}` as ComponentKey;
        components.push({
          key,
          providerId,
          kind: "Port" as KindName,
          name: providerId,
          entityKey: owner.entityKey,
          panelFace,
          healthSignals: [],
          fields: {},
          groupEntities: [],
        });
        rowOf.set(key, owner.row);
      });
    });
    return {
      response: { ...response, components },
      components: components.map((c) => c.key),
      rowOf,
    };
  });
}

/** The second endpoint of a Link spec: in the first endpoint's Row when asked and possible. */
function secondEndpoint(c: LinkSetCase, a: ComponentKey, spec: LinkSpec): ComponentKey | undefined {
  const others = c.components.filter((k) => k !== a);
  const sameRow = others.filter((k) => c.rowOf.get(k) === c.rowOf.get(a));
  const pool = spec.sameRow && sameRow.length > 0 ? sameRow : others;
  return pool[spec.b % Math.max(1, pool.length)];
}

/** The Link of a spec over the case's Components, or undefined when it has no two Components. */
export function linkOf(c: LinkSetCase, spec: LinkSpec): Link | undefined {
  const a = c.components[spec.a % Math.max(1, c.components.length)];
  if (a === undefined) return undefined;
  const b = secondEndpoint(c, a, spec);
  return b === undefined ? undefined : cableLink(spec.key, a, b);
}

/** A Link spec: a key and the choice of its two endpoints. */
export const arbLinkSpec: fc.Arbitrary<LinkSpec> = fc.record({
  key: arbLinkKey,
  a: fc.nat(),
  sameRow: fc.boolean(),
  b: fc.nat(),
});

/** Sets of 1 to `maxLinks` Links (default 12) over Layouts of 1 to 4 Rows. */
export function arbLinkSet(maxLinks = 12): fc.Arbitrary<LinkSetCase> {
  const hall = arbDataHallLayout({
    declared: false,
    minRows: 1,
    maxRows: 4,
    maxRacksPerRow: 5,
    maxPlacementsPerRack: 3,
  });
  return hall
    .map(standaloneLayoutAndState)
    .chain(withComponents)
    .filter((c) => c.components.length >= 2)
    .chain((c) =>
      fc
        .uniqueArray(arbLinkSpec, { minLength: 1, maxLength: maxLinks, selector: (s) => s.key })
        .map((specs) => {
          const links = specs.flatMap((s) => linkOf(c, s) ?? []);
          return { ...c, response: { ...c.response, links } };
        }),
    );
}
