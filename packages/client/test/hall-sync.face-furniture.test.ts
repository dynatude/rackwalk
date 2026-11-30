// HallSync places the open Data_Hall with the face furniture table of the current declarations,
// and reloads the hall's geometry when the declarations change (design.md of bugfix
// component-labels-and-marker-overlap, section 7).
import { signal } from "@preact/signals";
import type { ExtensionDeclarationPublic } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import type { HallEvent, HallEventListener } from "../src/app/store.js";
import { COMPUTE_CLIENT_PART } from "../src/extensions/compute/appearances.js";
import { BOUND_TEXT_MEASURE } from "../src/geometry/face-layout.js";
import type { HallGeometry } from "../src/geometry/place-hall.js";
import { buildAppearanceRegistry } from "../src/render-model/appearances.js";
import { faceFurnitureTable } from "../src/render-model/face-furniture.js";
import { HallSync } from "../src/renderer/hall-renderer.js";
import { fromLayoutAndState } from "../src/state/displayed-state.js";
import { COMPUTE_PUBLIC_DECLARATION } from "./support/arb/declarations.js";
import { reportedLowVmHallResponse } from "./support/fixed-hall.js";

const idle = { setHall: () => undefined, rebuild: () => [] };

describe("HallSync with a face furniture table", () => {
  it("places with the current declarations' table and reloads when they change", () => {
    const { registry } = buildAppearanceRegistry([COMPUTE_CLIENT_PART]);
    const declarations = signal<readonly ExtensionDeclarationPublic[]>([
      COMPUTE_PUBLIC_DECLARATION,
    ]);
    const listeners = new Set<HallEventListener>();
    const asked: (readonly ExtensionDeclarationPublic[])[] = [];
    const geometries: (HallGeometry | null)[] = [];
    const sync = new HallSync({
      store: {
        onHallEvent: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        declarations,
      },
      layers: {
        staticHall: idle,
        equipment: idle,
        components: idle,
        links: idle,
        highlights: idle,
      },
      faceFurniture: (d) => {
        asked.push(d);
        return faceFurnitureTable(d, registry, BOUND_TEXT_MEASURE);
      },
      onGeometry: (next) => geometries.push(next),
    });

    // No hall is open: a declarations change places nothing.
    declarations.value = [COMPUTE_PUBLIC_DECLARATION];
    expect(asked).toEqual([]);

    const state = fromLayoutAndState(reportedLowVmHallResponse());
    const event: HallEvent = { kind: "loaded", state };
    for (const listener of listeners) listener(event);
    expect(asked).toEqual([declarations.value]);
    expect(geometries).toHaveLength(1);

    const next = [COMPUTE_PUBLIC_DECLARATION];
    declarations.value = next;
    expect(asked.at(-1)).toBe(next);
    expect(geometries).toHaveLength(2);
    expect(geometries[1]).not.toBe(geometries[0]);
    expect(sync.geometry).toBe(geometries[1]);

    sync.dispose();
    declarations.value = [COMPUTE_PUBLIC_DECLARATION];
    expect(geometries).toHaveLength(2);
  });
});
