// Feature: network-topology, Property 18: Membership Association_Kinds keep to their member kinds.
// For all displayed states with group entities whose members are of several kinds and
// declarations with several membership Association_Kinds over one group entity kind, and for
// every selected Hall_Item or Selected_Group_Entity, `resolveAssociations` lists under each
// membership Association_Kind only Hall_Items whose record kind that Association_Kind's
// `memberRecordKinds` lists, and relates a selected member only to members of the same
// Association_Kind.
//
// **Validates: Requirements 4.15**
import type { AssociationKindPublic, ItemKey, KindName } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbMemberKindsCase } from "../../test/support/arb/member-kinds.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { resolveAssociations, type Selection } from "./associations.js";

describe("network-topology Property 18: membership Association_Kinds keep to their member kinds", () => {
  it("lists under each membership kind only members of its record kinds", () => {
    let listed = 0;
    fc.assert(
      fc.property(arbMemberKindsCase, ({ decl, state: wire, layersOn }) => {
        const state = fromLayoutAndState(wire);
        const kindOf = new Map<ItemKey, KindName>();
        for (const e of wire.entities) kindOf.set(e.key, e.kind);
        for (const c of wire.components) kindOf.set(c.key, c.kind);
        const allowed = new Map<KindName, ReadonlySet<KindName> | undefined>(
          decl.associationKinds.map((k: AssociationKindPublic) => [
            k.name,
            k.memberRecordKinds === undefined ? undefined : new Set(k.memberRecordKinds),
          ]),
        );
        const selections: Selection[] = [
          ...[...kindOf.keys()].map((key): Selection => ({ kind: "item", key })),
          ...wire.entities
            .filter((e) => e.kind === "Network")
            .map((e): Selection => ({ kind: "group", key: e.key })),
        ];
        for (const selection of selections) {
          const result = resolveAssociations(state, selection, layersOn, [decl]);
          for (const group of result.groups) {
            expect(allowed.has(group.kind)).toBe(true);
            const kinds = allowed.get(group.kind);
            if (kinds === undefined) continue;
            // A selected member relates only through the Association_Kinds that list its kind.
            if (selection.kind === "item") {
              const own = kindOf.get(selection.key);
              expect(own !== undefined && kinds.has(own)).toBe(true);
            }
            for (const member of group.members) {
              const memberKind = kindOf.get(member);
              expect(memberKind !== undefined && kinds.has(memberKind)).toBe(true);
              listed++;
            }
          }
        }
      }),
      { numRuns: 200 },
    );
    expect(listed).toBeGreaterThan(0);
  });
});
