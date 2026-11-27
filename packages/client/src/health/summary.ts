// The Health_Summary counts and the Health_Summary highlight (hall-view design.md, "Health
// summary, highlight, and notifications"; Requirement 3, criteria 7, 8, 14, 15, 16, 22;
// Requirement 4, criterion 21). Pure: no `three`, no DOM.
//
// Counts. `healthSummary` counts the Equipment items of each Equipment_Kind in each Health_State
// whatever View_Layers are on, and the Links of each Link_Kind that an Extension with an on
// View_Layer declares. `layersOn` holds the names of the Extensions whose View_Layer is on
// (`ExtensionDeclarationPublic.name`, design choice 28), never View_Layer display names. The
// Link_Kinds of an Extension that declares no View_Layer are always counted, because design
// choice 28 never filters the kinds of such an Extension by a View_Layer.
// Each Health_State is read from the backend's `HallHealth` as it stands:
// `health.equipment` for an Equipment item, which already includes the Components that count
// toward it, and `health.items` for a Link. Nothing here reads the Component_Draw_Distance.
//
// Choices that this module makes and that the property tests rely on:
// - Unresolved records are left out of the counts and the highlight alike. An Equipment item
//   counts only while `isEquipmentResolved` holds (its placement, entity, Rack, and Row are held),
//   and a Link only while `isLinkResolved` holds (both endpoint Components and their entities are
//   held). These are the records that the Hall_Renderer draws, so the Health_Summary never counts
//   an item that the Hall_View cannot show, and a highlighted count highlights exactly as many
//   Hall_Items as the count states.
// - A resolved item that has no entry in `HallHealth` counts as Unknown, because the client then
//   knows no Health_State for it.
// - Every Equipment_Kind that the declarations declare is listed, with zero counts where the
//   Data_Hall holds none, in declaration order; an Equipment_Kind that the Data_Hall holds but no
//   declaration declares follows, in code-unit order, so that every resolved Equipment item is
//   counted once. Link_Kinds are listed, with zero counts where the Data_Hall holds none, in
//   declaration order, for the declarations whose View_Layer is on or that declare none.
//
// Highlight. `summaryHighlight` returns the Equipment items or Links of the picked count, selected
// by the same rules as the counts, and the Overview_Map Racks that hold such an Equipment item or
// the Equipment item of an endpoint Component of such a Link. A Component whose entity has no
// resolved Equipment item adds no Rack. A Rack is listed only while the geometry places it, since
// the Overview_Map draws the Racks of the geometry.
//
// Clearing. `toggleSummaryPick` removes the highlight when the same count is picked again,
// `clearSummaryPick` is the Clear_Selection_Control, and `summaryPickAfterLayerOff` removes the
// highlight of a Link_Kind count when the View_Layer of the Extension that declares the Link_Kind
// is turned off; it takes that Extension's name, as `layersOn` does. A pick of an Equipment_Kind count survives every View_Layer change (Req 4.21).
import type {
  EntityKey,
  ExtensionDeclarationPublic,
  HealthState,
  KindName,
  LinkKey,
  RackId,
} from "@rackwalk/contract";
import type { HallGeometry } from "../geometry/place-hall.js";
import {
  type DisplayedState,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";

/** The number of items in each Health_State. */
export type StateCounts = Record<HealthState, number>;

/** The counts of one Equipment_Kind. */
export interface EquipmentKindCounts {
  kind: KindName;
  counts: StateCounts;
}

/** The counts of one Link_Kind, with the name of the Extension that declares it. */
export interface LinkKindCounts {
  kind: KindName;
  /** The Extension name (`ExtensionDeclarationPublic.name`), the key of `layersOn`. */
  extension: string;
  counts: StateCounts;
}

/** The content of the Health_Summary for the current Data_Hall. */
export interface SummaryCounts {
  equipment: EquipmentKindCounts[];
  links: LinkKindCounts[];
}

/** A picked Health_Summary count (design.md, UiState `healthSummaryHighlight`). */
export interface SummaryPick {
  kind: KindName;
  category: "equipment" | "link";
  state: HealthState;
}

/** The Hall_Items and the Overview_Map Racks of the Health_Summary highlight. */
export interface HighlightSet {
  equipment: Set<EntityKey>;
  links: Set<LinkKey>;
  racks: Set<RackId>;
}

function zeroCounts(): StateCounts {
  return { Critical: 0, Degraded: 0, Unknown: 0, Healthy: 0 };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The Health_State of a resolved Equipment item; Unknown when `HallHealth` has none. */
function equipmentState(state: DisplayedState, key: EntityKey): HealthState {
  return state.health.equipment[key]?.state ?? "Unknown";
}

/** The Health_State of a resolved Link; Unknown when `HallHealth` has none. */
function linkState(state: DisplayedState, key: LinkKey): HealthState {
  return state.health.items[key]?.state ?? "Unknown";
}

/** Whether the kinds of the Extension are shown: it declares no View_Layer, or its View_Layer is on. */
function layerShown(decl: ExtensionDeclarationPublic, layersOn: ReadonlySet<string>): boolean {
  return decl.viewLayer === undefined || layersOn.has(decl.name);
}

/**
 * The Health_Summary counts of the Data_Hall for the View_Layers that are on (see the header).
 * `layersOn` holds the names of the Extensions whose View_Layer is on (design choice 28).
 */
export function healthSummary(
  state: DisplayedState,
  decls: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
): SummaryCounts {
  const equipment = new Map<KindName, StateCounts>();
  for (const decl of decls) {
    for (const kind of decl.equipmentKinds) {
      if (!equipment.has(kind.name)) equipment.set(kind.name, zeroCounts());
    }
  }
  const undeclared = new Map<KindName, StateCounts>();
  for (const [key, placement] of state.placements) {
    if (!isEquipmentResolved(state, key)) continue;
    let counts = equipment.get(placement.equipmentKind) ?? undeclared.get(placement.equipmentKind);
    if (counts === undefined) {
      counts = zeroCounts();
      undeclared.set(placement.equipmentKind, counts);
    }
    counts[equipmentState(state, key)] += 1;
  }

  const links = new Map<KindName, LinkKindCounts>();
  for (const decl of decls) {
    if (!layerShown(decl, layersOn)) continue;
    for (const kind of decl.linkKinds) {
      if (!links.has(kind.name)) {
        links.set(kind.name, { kind: kind.name, extension: decl.name, counts: zeroCounts() });
      }
    }
  }
  if (links.size > 0) {
    for (const [key, link] of state.links) {
      const entry = links.get(link.kind);
      if (entry === undefined || !isLinkResolved(state, key)) continue;
      entry.counts[linkState(state, key)] += 1;
    }
  }

  return {
    equipment: [
      ...[...equipment].map(([kind, counts]) => ({ kind, counts })),
      ...[...undeclared]
        .sort(([a], [b]) => compareText(a, b))
        .map(([kind, counts]) => ({ kind, counts })),
    ],
    links: [...links.values()],
  };
}

/** The Health_Summary highlight of the pick; empty for no pick (see the header). */
export function summaryHighlight(
  state: DisplayedState,
  geometry: HallGeometry,
  pick: SummaryPick | null,
): HighlightSet {
  const highlight: HighlightSet = { equipment: new Set(), links: new Set(), racks: new Set() };
  if (pick === null) return highlight;

  const addRackOf = (entityKey: EntityKey): void => {
    if (!isEquipmentResolved(state, entityKey)) return;
    const rack = state.placements.get(entityKey)?.rack;
    if (rack !== undefined && geometry.racks.has(rack)) highlight.racks.add(rack);
  };

  if (pick.category === "equipment") {
    for (const [key, placement] of state.placements) {
      if (placement.equipmentKind !== pick.kind || !isEquipmentResolved(state, key)) continue;
      if (equipmentState(state, key) !== pick.state) continue;
      highlight.equipment.add(key);
      addRackOf(key);
    }
    return highlight;
  }

  for (const [key, link] of state.links) {
    if (link.kind !== pick.kind || !isLinkResolved(state, key)) continue;
    if (linkState(state, key) !== pick.state) continue;
    highlight.links.add(key);
    for (const endpoint of link.endpoints) {
      const component = state.components.get(endpoint);
      if (component !== undefined) addRackOf(component.entityKey);
    }
  }
  return highlight;
}

/** Whether two picks name the same Health_Summary count. */
export function samePick(a: SummaryPick, b: SummaryPick): boolean {
  return a.kind === b.kind && a.category === b.category && a.state === b.state;
}

/** The pick after the User selects a count: none when that count is already picked (Req 3.14). */
export function toggleSummaryPick(
  current: SummaryPick | null,
  pick: SummaryPick,
): SummaryPick | null {
  return current !== null && samePick(current, pick) ? null : pick;
}

/** The pick after the User activates the Clear_Selection_Control: none (Req 3.15). */
export function clearSummaryPick(_current: SummaryPick | null): null {
  return null;
}

/**
 * The pick after the User turns off the View_Layer of the Extension named `extension` (its
 * `ExtensionDeclarationPublic.name`, design choice 28): none when the pick is a count of a
 * Link_Kind that this Extension declares and the Extension declares a View_Layer (Req 3.22), and
 * unchanged otherwise.
 */
export function summaryPickAfterLayerOff(
  current: SummaryPick | null,
  decls: readonly ExtensionDeclarationPublic[],
  extension: string,
): SummaryPick | null {
  if (current === null || current.category !== "link") return current;
  const declaresKind = decls.some(
    (decl) =>
      decl.name === extension &&
      decl.viewLayer !== undefined &&
      decl.linkKinds.some((kind) => kind.name === current.kind),
  );
  return declaresKind ? null : current;
}
