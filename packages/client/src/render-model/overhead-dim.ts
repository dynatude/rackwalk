// The Links that keep their full strength in the Overhead_View (hall-polish design.md, design
// choice 31; Requirement 28, criteria 15 and 16). Pure: reads the DisplayedState and the selection.
import type { ComponentKey, EntityKey, LinkKey } from "@rackwalk/contract";
import type { Selection } from "../selection/types.js";
import type { DisplayedState } from "../state/displayed-state.js";

/** What the Overhead_View dim reads besides the DisplayedState. */
export interface OverheadContext {
  readonly selection: Selection;
  /** The Link keys of the Selected_Item, Association, Health_Summary, Hover, Focus, and See_Through highlights. */
  readonly highlighted: ReadonlySet<LinkKey>;
}

/** The Overhead_View dim that `linkDimTint` applies on top of the Filter's dim. */
export interface OverheadDim {
  /** Whether the Overhead_View is active. */
  readonly active: boolean;
  /** The Links that keep their full strength (`overheadKeptLinks`). */
  readonly kept: ReadonlySet<LinkKey>;
  /** The frame tint of the Rack of an Equipment item, as `DimSource.frameTintOf`, also without a Filter. */
  frameTintOf(entityKey: EntityKey): string;
}

/**
 * The Links that keep their full strength in the Overhead_View (Req 28.16): the Link that is the
 * Selected_Item, each Link with an end at a Component that is the Selected_Item or belongs to the
 * Selected_Item's entity, each highlighted Link, and each Degraded or Critical Link.
 */
export function overheadKeptLinks(
  state: DisplayedState,
  context: OverheadContext,
): ReadonlySet<LinkKey> {
  const kept = new Set<LinkKey>();
  const addLinksAt = (component: ComponentKey): void => {
    for (const link of state.linksByComponent.get(component) ?? []) kept.add(link);
  };

  const { selection } = context;
  if (selection.kind === "item") {
    const key = selection.key;
    if (state.links.has(key as LinkKey)) {
      kept.add(key as LinkKey);
    } else if (state.components.has(key as ComponentKey)) {
      addLinksAt(key as ComponentKey);
    } else if (state.entities.has(key as EntityKey)) {
      for (const component of state.componentsByEntity.get(key as EntityKey) ?? []) {
        addLinksAt(component);
      }
    }
  }

  for (const link of context.highlighted) {
    if (state.links.has(link)) kept.add(link);
  }

  for (const link of state.links.keys()) {
    const health = state.health.items[link]?.state;
    if (health === "Degraded" || health === "Critical") kept.add(link);
  }
  return kept;
}
