// fast-check arbitrary for the Overhead_View Link dim (hall-polish tasks.md, task 43.4; design.md,
// Property 45): a set of Links over a Layout (`arbLinkSet`) with random Link Health_States, a
// Selected_Item that is a Link, a Component, an Equipment item, an unknown key, or nothing, random
// sets of highlighted Links (with a key that the state does not hold), a hover and a focus target,
// and a Filter over the Equipment.
import type { EntityKey, HealthState, ItemKey, LayoutAndState, LinkKey } from "@rackwalk/contract";
import fc from "fast-check";
import type { Selection } from "../../../src/selection/types.js";
import { CONNECTION_ID } from "./hall-state.js";
import { arbLinkSet } from "./links.js";

const HEALTH_STATES: readonly HealthState[] = ["Healthy", "Degraded", "Critical", "Unknown"];

/** A Link key that no generated state holds. */
export const ABSENT_LINK = `${CONNECTION_ID}:absent-link` as LinkKey;

export interface LinkHighlightContext {
  /** The Layout and state, with each Link's Health_State in `health.items`. */
  response: LayoutAndState;
  selection: Selection;
  /** The highlighted Links besides the hover and focus targets; may hold `ABSENT_LINK`. */
  highlighted: ReadonlySet<LinkKey>;
  /** The item under the pointer and the item with keyboard focus, if any. */
  hover: ItemKey | undefined;
  focus: ItemKey | undefined;
  /** The Filter over the Equipment: whether it is active and the Equipment items it dims. */
  filter: { active: boolean; dimmed: ReadonlySet<EntityKey> };
}

/** The Link keys among the highlighted set and the hover and focus targets of a context. */
export function highlightedLinksOf(c: LinkHighlightContext): Set<LinkKey> {
  const links = new Set(c.response.links.map((l) => l.key as ItemKey));
  const out = new Set<LinkKey>(c.highlighted);
  for (const target of [c.hover, c.focus]) {
    if (target !== undefined && links.has(target)) out.add(target as LinkKey);
  }
  return out;
}

export const arbLinkHighlightContext: fc.Arbitrary<LinkHighlightContext> = arbLinkSet(10).chain(
  (set) => {
    const links = set.response.links.map((l) => l.key);
    const entities = set.response.entities.map((e) => e.key);
    const items: ItemKey[] = [...links, ...set.components, ...entities];
    const arbItem = fc.option(fc.constantFrom<ItemKey>(...items), { nil: undefined });
    const arbSelection: fc.Arbitrary<Selection> = fc.oneof(
      fc.constant<Selection>({ kind: "none" }),
      fc.constantFrom(...links).map((key): Selection => ({ kind: "item", key })),
      fc.constantFrom(...set.components).map((key): Selection => ({ kind: "item", key })),
      fc.constantFrom(...entities).map((key): Selection => ({ kind: "item", key })),
      fc.constant<Selection>({ kind: "item", key: `${CONNECTION_ID}:unknown` as ItemKey }),
    );
    return fc
      .record({
        health: fc.array(fc.constantFrom(...HEALTH_STATES), {
          minLength: links.length,
          maxLength: links.length,
        }),
        selection: arbSelection,
        highlighted: fc.subarray([...links, ABSENT_LINK]),
        hover: arbItem,
        focus: arbItem,
        filterActive: fc.boolean(),
        dimmed: fc.subarray(entities),
      })
      .map((r): LinkHighlightContext => {
        const items: LayoutAndState["health"]["items"] = { ...set.response.health.items };
        links.forEach((key, i) => {
          const state = r.health[i] ?? "Unknown";
          items[key] = state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
        });
        return {
          response: { ...set.response, health: { ...set.response.health, items } },
          selection: r.selection,
          highlighted: new Set(r.highlighted),
          hover: r.hover,
          focus: r.focus,
          filter: { active: r.filterActive, dimmed: new Set(r.dimmed) },
        };
      });
  },
);
