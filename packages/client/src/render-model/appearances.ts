// The appearance registry and the plain fallback (hall-view design.md, Overview idea 3, design
// choices 9 and 14, "Appearance registry, geometry, camera, and draw set"; Requirement 1, criteria
// 10, 11; Requirement 3, criteria 10, 19; Requirement 10, criteria 2, 3, 9, 10).
//
// Every Equipment_Kind, Component_Kind, and Link_Kind names an appearance identifier
// (`appearanceId`), and every Rack_Kind names an Overview_Map appearance identifier
// (`overviewAppearanceId`, hall-model Requirement 8, criterion 23). The client parts of the
// Extensions register their appearances here under those identifiers. `resolveAppearance` gives a
// kind the appearance that the registry provides for its identifier and otherwise the plain
// fallback: a plain unit labelled with the Equipment_Kind name on front and rear, a plain marker
// labelled with the Component_Kind name, a plain line labelled with the Link_Kind name in the
// tooltip, or an Overview_Map cell labelled with the Rack_Kind name. A resolution is one or the
// other, never both (Property 3).
//
// Pure data and pure functions: no DOM and no `three`. The three.js materials for an appearance
// come from the Extension's own three.js part (for the Compute_Extension,
// `extensions/compute/three-appearances.ts`), which reads the style names below.
//
// Registration is the one interface through which every Extension's client part registers, the
// Compute client part (`extensions/compute/appearances.ts`) included (design choice 9). It is
// immutable and deterministic: `registerClientPart` returns a new registry, the first registration
// of an identifier wins, and every later registration of it is reported as a conflict, in the
// order of the parts and of the entries within each part.
import type {
  ComponentKindPublic,
  EquipmentKindPublic,
  FieldValue,
  KindName,
  LinkKindPublic,
  PanelFace,
  RackKindPublic,
} from "@rackwalk/contract";
import { isCueSymbol } from "./state-cues.js";

// ---------------------------------------------------------------------------------------------
// Appearances
// ---------------------------------------------------------------------------------------------

/** Both Panel_Faces, front first. */
export const BOTH_FACES: readonly PanelFace[] = ["front", "rear"];

/** The longest field value, in code points, that a face label draws uncut (generic-resources design choice 12). */
export const DEFAULT_LABEL_MAX_LENGTH = 24;

/**
 * Text drawn on the named faces of each Equipment item: static `text`, or the value of a `field`
 * of the represented entity where the entity has a usable value of it (generic-resources design
 * choice 12). A field value longer than `maxLength` code points is cut, keeping the `keep` end.
 */
export interface FaceLabel {
  /** The text drawn, or, with `field`, the text drawn where the field has no usable value. */
  readonly text: string;
  /** A declared field of the represented entity whose value the label draws. */
  readonly field?: string;
  /** The longest value drawn uncut, in code points; `DEFAULT_LABEL_MAX_LENGTH` when absent. */
  readonly maxLength?: number;
  /** Which end of a cut value stays; `start` when absent. */
  readonly keep?: "start" | "end";
  readonly faces: readonly PanelFace[];
}

/**
 * The pattern of a face marker: the VM_Marker's diagonal hatch band, a band filled with a square
 * grid of round dots inside a thin outline (generic-resources design choice 12), or the
 * Switch_Equipment cue, a band holding a row of small square port outlines (network-topology
 * Requirement 10, criterion 2).
 */
export type MarkerPattern = "diagonal-hatch-band" | "dot-grid-band" | "port-row-band";

/**
 * A shape-and-text cue drawn across the named faces of each Equipment item, readable without
 * colour perception. The Compute_Extension's VM_Marker is one (Requirement 1, criterion 5).
 */
export interface FaceMarker {
  readonly pattern: MarkerPattern;
  readonly weight: "bold" | "regular";
  readonly text: string;
  readonly faces: readonly PanelFace[];
}

/** The appearance of the Equipment of an Equipment_Kind. */
export interface EquipmentAppearance {
  readonly id: string;
  /**
   * The face style, a name that the Extension's three.js part turns into materials, such as
   * `server` for the Compute_Extension.
   */
  readonly faceStyle: string;
  /**
   * Every Equipment item shows a Status_LED on its Front_Panel and its Rear_Panel, so no appearance
   * can leave it out.
   */
  readonly statusLed: true;
  /** Static text on the faces; absent for none. */
  readonly label?: FaceLabel;
  /** A face marker, such as the VM_Marker; absent for none. */
  readonly marker?: FaceMarker;
}

/**
 * A state cue of a Component: a declared field of the Component and, for each value of the field,
 * the cue symbol (`state-cues.ts`) drawn beside the Health_State icon (network-topology design
 * choice 12). The registry leaves out a Component appearance whose cue names a symbol that is not
 * a cue symbol.
 */
export interface StateCue {
  readonly field: string;
  /** The cue symbol of each value of the field, keyed by the value's text. */
  readonly symbols: Readonly<Record<string, string>>;
}

/** The appearance of the Components of a Component_Kind. */
export interface ComponentAppearance {
  readonly id: string;
  /** The marker style, a name that the Extension's three.js part turns into a shape and materials. */
  readonly markerStyle: string;
  /** A field of the Component and a cue symbol per value, drawn beside the Health_State icon. */
  readonly stateCue?: StateCue;
}

/**
 * The condition that dashes a Link: a field of the Link's connected Components and the value of it
 * that either connected Component reports (network-topology design choice 12).
 */
export interface DownField {
  readonly field: string;
  readonly value: FieldValue;
}

/** The appearance of the Links of a Link_Kind while the Reduced_Detail_Mode is inactive. */
export interface LinkAppearance {
  readonly id: string;
  /** The line style, a name that the Extension's three.js part turns into geometry and materials. */
  readonly lineStyle: string;
  /** Dash the Link when a connected Component reports this value of this field. */
  readonly downField?: DownField;
}

/** The outline of an Overview_Map cell. */
export type OverviewOutline = "solid" | "double" | "dashed" | "dotted" | "thick";

/** The fill pattern of an Overview_Map cell. */
export type OverviewPattern =
  | "none"
  | "diagonal-hatch"
  | "cross-hatch"
  | "dots"
  | "horizontal-lines";

/**
 * The shape and pattern of an Overview_Map cell, by which the Racks of one Rack_Kind differ from
 * those of every other Rack_Kind without colour (Requirement 3, criterion 10).
 */
export interface OverviewLook {
  readonly outline: OverviewOutline;
  readonly pattern: OverviewPattern;
}

/** The Overview_Map appearance of the Racks of a Rack_Kind. */
export interface OverviewAppearance extends OverviewLook {
  readonly id: string;
}

// ---------------------------------------------------------------------------------------------
// The plain fallback
// ---------------------------------------------------------------------------------------------

/** A plain unit labelled with the Equipment_Kind name on front and rear (Requirement 1, criterion 11). */
export interface PlainUnit {
  readonly shape: "plain-unit";
  readonly statusLed: true;
  readonly label: FaceLabel;
}

/** A plain marker labelled with the Component_Kind name (Requirement 10, criterion 3). */
export interface PlainMarker {
  readonly shape: "plain-marker";
  readonly label: string;
}

/** A plain line labelled with the Link_Kind name in the Link's tooltip (Requirement 10, criterion 10). */
export interface PlainLine {
  readonly shape: "plain-line";
  readonly tooltipLabel: string;
}

/**
 * The look of the labelled Overview_Map cell. No registered Overview_Map appearance may take it,
 * so a Rack_Kind with an appearance also differs from every Rack_Kind drawn as a plain cell.
 */
export const PLAIN_OVERVIEW_LOOK: OverviewLook = { outline: "dotted", pattern: "none" };

/** An Overview_Map cell labelled with the Rack_Kind name (Requirement 3, criterion 19). */
export interface PlainOverviewCell extends OverviewLook {
  readonly shape: "labelled-cell";
  readonly label: string;
}

// ---------------------------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------------------------

/** The four tables of the registry, in the terms of the kinds whose identifiers key them. */
export type AppearanceCategory = "equipment" | "component" | "link" | "overview";

/** The appearances keyed by appearance identifier (design.md, "Appearance registry"). */
export interface AppearanceRegistry {
  equipment(id: string): EquipmentAppearance | undefined;
  component(id: string): ComponentAppearance | undefined;
  link(id: string): LinkAppearance | undefined;
  overview(id: string): OverviewAppearance | undefined;
}

/** The appearances that one Extension's client part provides, each list in its own order. */
export interface ClientAppearances {
  readonly equipment?: readonly EquipmentAppearance[];
  readonly component?: readonly ComponentAppearance[];
  readonly link?: readonly LinkAppearance[];
  readonly overview?: readonly OverviewAppearance[];
}

/**
 * The client part of one Extension: what the Rackwalk_Client draws for the Extension's kinds. The
 * Compute client part and every later Extension package's client part take this shape.
 */
export interface ClientExtensionPart {
  /** The Extension's name, as its Extension_Declaration states it. */
  readonly extension: string;
  readonly appearances: ClientAppearances;
}

/** A registry built by registration, which also tells which part registered each identifier. */
export interface ClientAppearanceRegistry extends AppearanceRegistry {
  /** The Extensions whose client parts are registered, in registration order. */
  readonly extensions: readonly string[];
  /** The Extension whose client part registered the identifier in the category, if any. */
  registeredBy(category: AppearanceCategory, id: string): string | undefined;
}

/** A registration that was left out, with the reason. */
export type AppearanceConflict =
  | {
      /** A second client part for an Extension that already has one; the whole part is left out. */
      readonly type: "duplicate-part";
      readonly extension: string;
    }
  | {
      /** An identifier that is already registered in the category; the first registration stays. */
      readonly type: "duplicate-id";
      readonly category: AppearanceCategory;
      readonly id: string;
      readonly extension: string;
      readonly registeredBy: string;
    }
  | {
      /**
       * An Overview_Map appearance whose outline and pattern equal those of a registered one, or of
       * the plain cell (`registeredBy` absent), so its Rack_Kind would not differ from that other
       * one (Requirement 3, criterion 10).
       */
      readonly type: "same-overview-look";
      readonly id: string;
      readonly extension: string;
      readonly sameAs?: { readonly id: string; readonly registeredBy: string };
    }
  | {
      /**
       * A Component appearance whose state cue gives a value a symbol that is not a cue symbol
       * (`state-cues.ts`), so the Hall_Renderer has no glyph to draw for it; the appearance is left
       * out, reported once for each such value in the order the cue lists them.
       */
      readonly type: "unknown-cue-symbol";
      readonly id: string;
      readonly extension: string;
      readonly field: string;
      readonly value: string;
      readonly symbol: string;
    };

export interface RegistrationResult {
  readonly registry: ClientAppearanceRegistry;
  /** The registrations left out, in the order the part lists them; empty when none was. */
  readonly conflicts: readonly AppearanceConflict[];
}

interface Entry<A> {
  readonly appearance: A;
  readonly extension: string;
}

interface Tables {
  readonly equipment: ReadonlyMap<string, Entry<EquipmentAppearance>>;
  readonly component: ReadonlyMap<string, Entry<ComponentAppearance>>;
  readonly link: ReadonlyMap<string, Entry<LinkAppearance>>;
  readonly overview: ReadonlyMap<string, Entry<OverviewAppearance>>;
}

/** The tables behind each registry that this module built, reachable for `registerClientPart` only. */
const TABLES = new WeakMap<ClientAppearanceRegistry, Tables>();

function registryOf(tables: Tables, extensions: readonly string[]): ClientAppearanceRegistry {
  const registry: ClientAppearanceRegistry = Object.freeze({
    extensions: Object.freeze([...extensions]),
    equipment: (id: string) => tables.equipment.get(id)?.appearance,
    component: (id: string) => tables.component.get(id)?.appearance,
    link: (id: string) => tables.link.get(id)?.appearance,
    overview: (id: string) => tables.overview.get(id)?.appearance,
    registeredBy: (category: AppearanceCategory, id: string) => tables[category].get(id)?.extension,
  });
  TABLES.set(registry, tables);
  return registry;
}

function tablesOf(registry: ClientAppearanceRegistry): Tables {
  const tables = TABLES.get(registry);
  if (tables === undefined) {
    throw new Error("registerClientPart takes a registry built by this module");
  }
  return tables;
}

/** The registry that provides no appearance. */
export const EMPTY_APPEARANCE_REGISTRY: ClientAppearanceRegistry = registryOf(
  { equipment: new Map(), component: new Map(), link: new Map(), overview: new Map() },
  [],
);

const sameLook = (a: OverviewLook, b: OverviewLook): boolean =>
  a.outline === b.outline && a.pattern === b.pattern;

/** Adds the entries of one category, reporting each identifier that is already registered. */
function addEntries<A extends { readonly id: string }>(
  category: AppearanceCategory,
  table: ReadonlyMap<string, Entry<A>>,
  appearances: readonly A[] | undefined,
  extension: string,
  conflicts: AppearanceConflict[],
  accept: (appearance: A, table: ReadonlyMap<string, Entry<A>>) => boolean = () => true,
): ReadonlyMap<string, Entry<A>> {
  if (appearances === undefined || appearances.length === 0) {
    return table;
  }
  const next = new Map(table);
  for (const appearance of appearances) {
    const existing = next.get(appearance.id);
    if (existing !== undefined) {
      conflicts.push({
        type: "duplicate-id",
        category,
        id: appearance.id,
        extension,
        registeredBy: existing.extension,
      });
    } else if (accept(appearance, next)) {
      next.set(appearance.id, { appearance, extension });
    }
  }
  return next;
}

/**
 * Registers one Extension's client part and returns the new registry; the given registry is not
 * changed. A second part for the same Extension is left out whole. Within a category, the first
 * registration of an identifier stays and each later one is reported. An Overview_Map appearance
 * that looks like a registered one, or like the plain cell, is left out and reported, so each
 * Rack_Kind with an appearance differs from every other Rack_Kind. A Component appearance whose
 * state cue names a symbol that is not a cue symbol is left out and reported, so its
 * Component_Kind is drawn as the plain marker.
 */
export function registerClientPart(
  registry: ClientAppearanceRegistry,
  part: ClientExtensionPart,
): RegistrationResult {
  if (registry.extensions.includes(part.extension)) {
    return { registry, conflicts: [{ type: "duplicate-part", extension: part.extension }] };
  }
  const tables = tablesOf(registry);
  const conflicts: AppearanceConflict[] = [];
  const { extension, appearances } = part;
  const next: Tables = {
    equipment: addEntries(
      "equipment",
      tables.equipment,
      appearances.equipment,
      extension,
      conflicts,
    ),
    component: addEntries(
      "component",
      tables.component,
      appearances.component,
      extension,
      conflicts,
      (appearance) => {
        const cue = appearance.stateCue;
        if (cue === undefined) {
          return true;
        }
        let known = true;
        for (const [value, symbol] of Object.entries(cue.symbols)) {
          if (!isCueSymbol(symbol)) {
            conflicts.push({
              type: "unknown-cue-symbol",
              id: appearance.id,
              extension,
              field: cue.field,
              value,
              symbol,
            });
            known = false;
          }
        }
        return known;
      },
    ),
    link: addEntries("link", tables.link, appearances.link, extension, conflicts),
    overview: addEntries(
      "overview",
      tables.overview,
      appearances.overview,
      extension,
      conflicts,
      (appearance, table) => {
        if (sameLook(appearance, PLAIN_OVERVIEW_LOOK)) {
          conflicts.push({ type: "same-overview-look", id: appearance.id, extension });
          return false;
        }
        for (const [id, entry] of table) {
          if (sameLook(appearance, entry.appearance)) {
            conflicts.push({
              type: "same-overview-look",
              id: appearance.id,
              extension,
              sameAs: { id, registeredBy: entry.extension },
            });
            return false;
          }
        }
        return true;
      },
    ),
  };
  return { registry: registryOf(next, [...registry.extensions, extension]), conflicts };
}

/** Registers the client parts in order, starting from the empty registry. */
export function buildAppearanceRegistry(parts: readonly ClientExtensionPart[]): RegistrationResult {
  let registry = EMPTY_APPEARANCE_REGISTRY;
  const conflicts: AppearanceConflict[] = [];
  for (const part of parts) {
    const result = registerClientPart(registry, part);
    registry = result.registry;
    conflicts.push(...result.conflicts);
  }
  return { registry, conflicts };
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

interface CategoryTypes {
  equipment: {
    kind: Pick<EquipmentKindPublic, "name" | "appearanceId">;
    appearance: EquipmentAppearance;
    plain: PlainUnit;
  };
  component: {
    kind: Pick<ComponentKindPublic, "name" | "appearanceId">;
    appearance: ComponentAppearance;
    plain: PlainMarker;
  };
  link: {
    kind: Pick<LinkKindPublic, "name" | "appearanceId">;
    appearance: LinkAppearance;
    plain: PlainLine;
  };
  overview: {
    kind: Pick<RackKindPublic, "name" | "overviewAppearanceId">;
    appearance: OverviewAppearance;
    plain: PlainOverviewCell;
  };
}

/**
 * A kind to resolve: an Equipment_Kind, Component_Kind, or Link_Kind with its appearance
 * identifier, or a Rack_Kind (`overview`) with its Overview_Map appearance identifier.
 */
export type KindRef<C extends AppearanceCategory = AppearanceCategory> =
  C extends AppearanceCategory
    ? { readonly category: C; readonly kind: CategoryTypes[C]["kind"] }
    : never;

/** The resolution of a kind: its registered appearance, or else the plain fallback, never both. */
export type ResolvedAppearance<C extends AppearanceCategory = AppearanceCategory> =
  C extends AppearanceCategory
    ?
        | {
            readonly category: C;
            readonly kindName: KindName;
            readonly source: "appearance";
            readonly appearance: CategoryTypes[C]["appearance"];
          }
        | {
            readonly category: C;
            readonly kindName: KindName;
            readonly source: "plain";
            readonly plain: CategoryTypes[C]["plain"];
          }
    : never;

/** The plain fallback of a kind, labelled with the kind's name. */
export function plainFallback<C extends AppearanceCategory>(
  category: C,
  kindName: KindName,
): CategoryTypes[C]["plain"];
export function plainFallback(
  category: AppearanceCategory,
  kindName: KindName,
): PlainUnit | PlainMarker | PlainLine | PlainOverviewCell {
  switch (category) {
    case "equipment":
      return {
        shape: "plain-unit",
        statusLed: true,
        label: { text: kindName, faces: BOTH_FACES },
      };
    case "component":
      return { shape: "plain-marker", label: kindName };
    case "link":
      return { shape: "plain-line", tooltipLabel: kindName };
    case "overview":
      return { shape: "labelled-cell", label: kindName, ...PLAIN_OVERVIEW_LOOK };
  }
}

function lookup(ref: KindRef, registry: AppearanceRegistry) {
  switch (ref.category) {
    case "equipment":
      return registry.equipment(ref.kind.appearanceId);
    case "component":
      return registry.component(ref.kind.appearanceId);
    case "link":
      return registry.link(ref.kind.appearanceId);
    case "overview":
      return registry.overview(ref.kind.overviewAppearanceId);
  }
}

/**
 * The appearance that the registry provides for the kind's identifier, or else the kind's plain
 * fallback (Property 3).
 */
export function resolveAppearance<C extends AppearanceCategory>(
  ref: KindRef<C>,
  registry: AppearanceRegistry,
): ResolvedAppearance<C> {
  const { category, kind } = ref as KindRef;
  const appearance = lookup(ref as KindRef, registry);
  const resolved =
    appearance !== undefined
      ? { category, kindName: kind.name, source: "appearance" as const, appearance }
      : {
          category,
          kindName: kind.name,
          source: "plain" as const,
          plain: plainFallback(category, kind.name),
        };
  return resolved as ResolvedAppearance<C>;
}
