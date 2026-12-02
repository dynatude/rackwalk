// Feature: network-topology, Property 20: Topology_Definition entries that name derived items are rejected
//
// For all Topology_Definition files, `checkDerivedReferences` gives one error for each entry
// identifier, Component entity identifier, Link Component identifier, membership member, and
// membership Group_Entity whose value starts with `DERIVED_ID_PREFIX`, at that value's path, and
// no other error, so that a file without derived identifiers passes the check and no
// Topology_Definition adds a Network_Port or a Network_Cable to a derived item (Dependencies,
// item 26).
//
// **Validates: Requirements 9.7**
import {
  type ConnectionId,
  DERIVED_ID_PREFIX,
  type KindName,
  type ProviderId,
  type TopologyDefinitionFile,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkDerivedReferences } from "./records.js";

type Path = (string | number)[];

/** A plain identifier, which never starts with the prefix, or a derived one; each about half the time. */
const anyId: fc.Arbitrary<ProviderId> = fc.oneof(
  fc.string({ maxLength: 12 }).map((rest) => `p-${rest}` as ProviderId),
  fc
    .tuple(fc.stringMatching(/^[a-z][a-z-]{0,10}$/), fc.string({ maxLength: 12 }))
    .map(([role, source]) => `${DERIVED_ID_PREFIX}${role}:${source}` as ProviderId),
);
const kind = fc.constantFrom("Switch", "Network_Port", "Network_Cable") as fc.Arbitrary<KindName>;

const fileArb: fc.Arbitrary<TopologyDefinitionFile> = fc.record({
  connectionId: fc.constant("conn-1" as ConnectionId),
  regionName: fc.constant("region-a"),
  entities: fc.array(
    fc.record({ kind, id: anyId, name: fc.string(), region: fc.constant("region-a") }),
    { maxLength: 5 },
  ),
  components: fc.array(fc.record({ kind, id: anyId, name: fc.string(), entityId: anyId }), {
    maxLength: 5,
  }),
  links: fc.array(fc.record({ kind, id: anyId, componentIds: fc.tuple(anyId, anyId) }), {
    maxLength: 5,
  }),
  memberships: fc.array(
    fc.record({
      associationKind: fc.constant("Network_Membership" as KindName),
      memberId: anyId,
      groupEntityId: anyId,
    }),
    { maxLength: 5 },
  ),
});

/** Every checked value of the file with its path, in the file's order. */
function checkedValues(file: TopologyDefinitionFile): [Path, ProviderId][] {
  const values: [Path, ProviderId][] = [];
  file.entities.forEach((e, i) => {
    values.push([["entities", i, "id"], e.id]);
  });
  file.components.forEach((c, i) => {
    values.push([["components", i, "id"], c.id], [["components", i, "entityId"], c.entityId]);
  });
  file.links.forEach((l, i) => {
    values.push([["links", i, "id"], l.id]);
    l.componentIds.forEach((id, end) => {
      values.push([["links", i, "componentIds", end], id]);
    });
  });
  file.memberships.forEach((m, i) => {
    values.push(
      [["memberships", i, "memberId"], m.memberId],
      [["memberships", i, "groupEntityId"], m.groupEntityId],
    );
  });
  return values;
}

describe("Property 20: Topology_Definition entries that name derived items are rejected", () => {
  it("gives one error at the path of each derived identifier and no other error", () => {
    fc.assert(
      fc.property(fileArb, (file) => {
        const derived = checkedValues(file).filter(([, id]) => id.startsWith(DERIVED_ID_PREFIX));
        const errors = checkDerivedReferences(file);
        expect(errors.map((error) => error.path)).toEqual(derived.map(([path]) => path));
        errors.forEach((error, index) => {
          expect(error.reason).toContain(JSON.stringify(derived[index]?.[1]));
        });
      }),
      { numRuns: 200 },
    );
  });
});
