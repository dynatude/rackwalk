// Property 45: The Links dimmed in the Overhead_View (hall-polish design.md; tasks.md, task 43.4).
// Model-based: `overheadKeptLinks` and the dim of `linkSegmentArray` / `linkDimTint` against a
// plain reference of the kept set and of the Filter's Dimmed_Items.
//
// "One dim" is checked against the Filter's own dim: a Link dimmed by the Overhead_View takes the
// colour that a Filter dimming both its ends gives it, and a Link that both dim has that colour
// too, so one factor of `dimFactorOfLinear` is applied, never two. The factor scales the three
// linear channels alike, which keeps the CIELAB hue (a* and b* scale by the same cube root).
//
// "Unchanged parts": the Cable_Tray and Rack_Beacon builders take no `OverheadDim` (task 43.3), so
// nothing of the Overhead_View reaches their colours; there is nothing to vary here.
import type { EntityKey, LinkKey, RackId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbLinkHighlightContext,
  highlightedLinksOf,
  type LinkHighlightContext,
} from "../../test/support/arb/link-highlight-context.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../overlays/palette.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import type { DimSource } from "./dim.js";
import {
  LINK_SEGMENT_STRIDE,
  type LinkInstance,
  type LinkInstanceSet,
  linkDimTint,
  linkSegmentArray,
  SEGMENT_OFFSETS,
} from "./link-instances.js";
import { type OverheadDim, overheadKeptLinks } from "./overhead-dim.js";
import { toLinearRgb } from "./shading.js";

const RUNS = { numRuns: 200 };
const TINTS = ["#3b313f", HALL_COLOURS.rackFrame, "#2a3a4a"] as const;

/** A frame tint per Equipment item, fixed by its key. */
function frameTintOf(entityKey: EntityKey): string {
  let h = 0;
  for (const ch of entityKey) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return TINTS[h % TINTS.length] ?? HALL_COLOURS.rackFrame;
}

function dimSource(active: boolean, dimmed: ReadonlySet<EntityKey>): DimSource {
  return { active, dimmed, matchingRacks: new Set<RackId>(), matching: 0, frameTintOf };
}

/** The plain reference of the kept set (Req 28.16). */
function referenceKept(c: LinkHighlightContext): Set<LinkKey> {
  const componentEntity = new Map(c.response.components.map((m) => [m.key, m.entityKey]));
  const highlighted = highlightedLinksOf(c);
  const selected = c.selection.kind === "item" ? c.selection.key : undefined;
  const kept = new Set<LinkKey>();
  for (const link of c.response.links) {
    const health = c.response.health.items[link.key]?.state;
    const ends = link.endpoints;
    if (
      selected === link.key ||
      ends.some((e) => e === selected || componentEntity.get(e) === selected) ||
      highlighted.has(link.key) ||
      health === "Degraded" ||
      health === "Critical"
    ) {
      kept.add(link.key);
    }
  }
  return kept;
}

/** One-segment instances whose colour is the Link's Health_State colour in linear light. */
function instanceSet(c: LinkHighlightContext): LinkInstanceSet {
  const state = fromLayoutAndState(c.response);
  const instances = c.response.links.map((link) => {
    const health = c.response.health.items[link.key]?.state ?? "Unknown";
    const segments = new Float32Array(LINK_SEGMENT_STRIDE);
    const rgb = toLinearRgb(HEALTH_COLOURS[health]);
    segments.set([rgb.r, rgb.g, rgb.b], SEGMENT_OFFSETS.color);
    return {
      key: link.key,
      health,
      segments,
      sources: {
        endpoints: [
          state.components.get(link.endpoints[0]),
          state.components.get(link.endpoints[1]),
        ],
      },
    } as unknown as LinkInstance;
  });
  return {
    instances,
    byKey: new Map(instances.map((i) => [i.key, i])),
    segmentCount: instances.length,
  } as unknown as LinkInstanceSet;
}

function colourAt(out: Float32Array, index: number): [number, number, number] {
  const i = index * LINK_SEGMENT_STRIDE + SEGMENT_OFFSETS.color;
  return [out[i] ?? 0, out[i + 1] ?? 0, out[i + 2] ?? 0];
}

describe("Property 45: The Links dimmed in the Overhead_View", () => {
  it("keeps, dims once, and matches the Filter's dim", () => {
    /** **Validates: Requirements 28.15, 28.16, 28.17, 28.18, 28.19** */
    fc.assert(
      fc.property(arbLinkHighlightContext, fc.boolean(), (c, overheadActive) => {
        const state = fromLayoutAndState(c.response);
        const kept = overheadKeptLinks(state, {
          selection: c.selection,
          highlighted: highlightedLinksOf(c),
        });
        const expectedKept = referenceKept(c);
        expect([...kept].sort()).toEqual([...expectedKept].sort());

        const filter = dimSource(c.filter.active, c.filter.dimmed);
        const overhead: OverheadDim = { active: overheadActive, kept, frameTintOf };
        const set = instanceSet(c);
        const plain = linkSegmentArray(set);
        const filtered = linkSegmentArray(set, undefined, filter);
        const both = linkSegmentArray(set, undefined, filter, overhead);
        // The Filter's dim of every Link, the reference colour of a dimmed Link.
        const allDimmed = dimSource(true, new Set(c.response.entities.map((e) => e.key)));
        const filterDim = linkSegmentArray(set, undefined, allDimmed);

        set.instances.forEach((instance, i) => {
          const [a, b] = c.response.links[i]?.endpoints ?? [];
          const entityOf = (k: unknown) =>
            c.response.components.find((m) => m.key === k)?.entityKey;
          const ea = entityOf(a);
          const eb = entityOf(b);
          const byFilter =
            c.filter.active &&
            ea !== undefined &&
            eb !== undefined &&
            c.filter.dimmed.has(ea) &&
            c.filter.dimmed.has(eb);
          const dimmed = byFilter || (overheadActive && !expectedKept.has(instance.key));

          // The dimmed set: Filter Dimmed_Items, plus the Links not kept while active.
          expect(linkDimTint(instance, filter, overhead) !== undefined).toBe(dimmed);
          expect(linkDimTint(instance, filter) !== undefined).toBe(byFilter);

          // One dim: the dimmed colour is the Filter's dim of the Link; others are unchanged.
          expect(colourAt(both, i)).toEqual(dimmed ? colourAt(filterDim, i) : colourAt(plain, i));
          expect(colourAt(filtered, i)).toEqual(
            byFilter ? colourAt(filterDim, i) : colourAt(plain, i),
          );

          // The factor scales the channels alike, so the hue is kept.
          const [r0, g0, b0] = colourAt(plain, i);
          const [r1, g1, b1] = colourAt(both, i);
          const max = Math.max(r0, g0, b0);
          if (max > 0) {
            const k = (max === r0 ? r1 / r0 : max === g0 ? g1 / g0 : b1 / b0) || 0;
            expect(r1).toBeCloseTo(r0 * k, 5);
            expect(g1).toBeCloseTo(g0 * k, 5);
            expect(b1).toBeCloseTo(b0 * k, 5);
          }
        });
      }),
      RUNS,
    );
  });
});
