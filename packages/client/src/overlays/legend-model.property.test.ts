// Property 20: The Legend equals the drawable cues (hall-polish design.md, Correctness Properties;
// tasks.md, task 22.2).
//
// **Validates: Requirements 4.14, 12.2, 12.3, 12.4, 12.5, 12.6**
//
// Task 45.5 extends the property to the blocks: some cases take the Rows and the blocks of a
// zoned Data_Hall (`arbZonedDataHall` laid out by `placeHall`), and the `block` group, after
// `aisle`, holds exactly one Block_Mark entry per block in hall order, whose tint is
// `blockTintOf` of that block and whose name holds the block's name (`blockText`).
//
// For all appearance registries built from client parts (`arbClientPart`: the real Compute,
// Network, and Generic parts and generated parts with Quantity_Gauges, traffic marks, and
// Color_By_Modes), public Extension_Declarations (`arbPublicDeclarations`, with appearance
// identifiers drawn from the registered ones so that kinds resolve to appearances as well as to
// plain fallbacks, any subset of the Extensions enabled, and sometimes one declaration repeated),
// resolved Color_By_Modes (`resolveColorBy` over stored identifiers, enabled Extensions, and
// Capability_Sets), and the Rows of a Data_Hall, the entries of `legendModel` equal, group by
// group, the cues of an independent reference. The reference asks the Hall_Renderer's own
// drawing code what it can draw for those declarations:
//   - `faceContentOf` for the face markers, the plain units, and the Power_Indicator faces;
//   - `resolveAppearance` and `cueSymbolOf` for the plain markers and the state cue drawn for
//     each value of a cue's field;
//   - `resolveAppearance`, `linkWidthOf`, and `linkHasTierCue` for the plain lines, the down-dash,
//     the Link widths, and the tier cue, with the Equipment_Kinds' declared appearance identifiers
//     as `link-instances.ts` passes them;
//   - `resolveRackLook` and `resolveAppearance` for each Rack_Look and its Overview_Map cell;
//   - the gauge outline rule of `equipment-instances.ts` (every gauge of the mode's field on an
//     appearance that the mode lists, drawn only where `gaugesDrawn` finds a drawn gauge area) and
//     `gaugeOutlinePixels`;
//   - the ranks of the Association_Highlights in declaration order (`highlight-instances.ts`);
//   - `stepOf`, `stepPalette`, `faceColourFor`, and `availabilityZoneTints` for the palette.
// Each entry carries the table entry the renderer draws from (Req 12.4) and a text name that
// names its kind, value, or zone (Req 12.6). The value of each quantity step in the Legend's text
// is checked against the step boundaries found by bisection over `stepOf`, and the colour of each
// step against `faceColourFor` at a value inside the step (Req 4.14).
import {
  type CapabilitySet,
  COLOR_BY_MODES,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type KindName,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbClientPart,
  GENERATED_COMPONENT_IDS,
  GENERATED_EQUIPMENT_IDS,
  REAL_CLIENT_PARTS,
  UNKNOWN_COLOR_BY_MODE_IDS,
} from "../../test/support/arb/client-parts.js";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { DEFAULT_AISLE_WIDTH, placeHall } from "../geometry/place-hall.js";
import { POWER_INDICATORS, POWER_STATES } from "../panels/panel-content.js";
import {
  buildAppearanceRegistry,
  type ClientExtensionPart,
  type ColorByModeRegistration,
  type EquipmentAppearance,
  linkHasTierCue,
  linkWidthOf,
  type QuantityScale,
  resolveAppearance,
  resolveRackLook,
} from "../render-model/appearances.js";
import { BLOCK_OUTLINE_WIDTH } from "../render-model/block-marks.js";
import { blockTintOf } from "../render-model/block-tint.js";
import {
  AVAILABILITY_ZONE_TINTS,
  availabilityZoneTints,
  faceColourFor,
  type ResolvedColorBy,
  resolveColorBy,
  STEP_PALETTE_MAX,
  stepPalette,
} from "../render-model/color-by.js";
import { cueSymbolOf } from "../render-model/component-instances.js";
import { KIND_TAG_PLATE_COLOUR } from "../render-model/equipment-instances.js";
import { faceContentOf } from "../render-model/face-furniture.js";
import {
  FREE_RACK_OUTLINE_INSET,
  FREE_RACK_OUTLINE_WIDTH,
  LANDING_MARK_COLOUR,
  LANDING_MARK_INNER_RADIUS,
  LANDING_MARK_OUTER_RADIUS,
} from "../render-model/floor-marks.js";
import { HEALTH_ICON, HEALTH_ICON_SHAPE } from "../render-model/health-icons.js";
import {
  associationStyle,
  CHANGE_PULSE_STYLE,
  FOCUS_STYLE,
  HOVER_STYLE,
  SELECTED_HEAVY_STYLE,
  SELECTED_STYLE,
  SUMMARY_STYLE,
  seeThroughStyle,
} from "../render-model/highlight-instances.js";
import {
  LINK_DOWN_DASH,
  LINK_HEALTH_PATTERNS,
  LINK_MIN_PIXEL_WIDTH,
  LINK_TIER_SLEEVE,
  PLAIN_LINE_PIXEL_WIDTH,
} from "../render-model/link-instances.js";
import {
  PENDING_PULSE_LEVELS,
  POWER_CAP_COLOURS,
  ringColour,
  ringForm,
} from "../render-model/power-button.js";
import { gaugesDrawn, stepOf } from "../render-model/quantity.js";
import { CUE_GLYPHS } from "../render-model/state-cues.js";
import { gaugeOutlinePixels } from "../render-model/text-size.js";
import { TYPE_ACCENT_PALETTE } from "../render-model/type-code.js";
import { zoneLabel } from "../render-model/zone-label.js";
import {
  LEGEND_GROUPS,
  type LegendBlock,
  type LegendEntry,
  type LegendGroup,
  type LegendRow,
  legendModel,
} from "./legend-model.js";
import { kindLabel } from "./overlay-text.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "./palette.js";
import { blockText } from "./position-readout-model.js";

const RUNS = { numRuns: 150 };

// ---- Arbitraries -------------------------------------------------------------------------------

type Category = "equipment" | "component" | "link" | "overview";

const registeredIds = (category: Category): string[] =>
  REAL_CLIENT_PARTS.flatMap((part) => (part.appearances[category] ?? []).map((a) => a.id));

const EQUIPMENT_ID_POOL = [...GENERATED_EQUIPMENT_IDS, ...registeredIds("equipment")];
const COMPONENT_ID_POOL = [...GENERATED_COMPONENT_IDS, ...registeredIds("component")];
const LINK_ID_POOL = registeredIds("link");
const OVERVIEW_ID_POOL = registeredIds("overview");

/** The kind's own identifier, or one that a client part may register. */
function arbId(own: string, pool: readonly string[]): fc.Arbitrary<string> {
  return pool.length === 0
    ? fc.constant(own)
    : fc.oneof(fc.constant(own), fc.constantFrom(...pool));
}

function arbEach<K>(kinds: readonly K[], each: (kind: K) => fc.Arbitrary<K>): fc.Arbitrary<K[]> {
  return kinds.length === 0 ? fc.constant([]) : fc.tuple(...kinds.map(each));
}

/** The declaration with each kind's appearance identifier kept or replaced by a registrable one. */
function arbRemapped(decl: ExtensionDeclarationPublic): fc.Arbitrary<ExtensionDeclarationPublic> {
  return fc
    .record({
      equipmentKinds: arbEach(decl.equipmentKinds, (k) =>
        arbId(k.appearanceId, EQUIPMENT_ID_POOL).map((appearanceId) => ({ ...k, appearanceId })),
      ),
      componentKinds: arbEach(decl.componentKinds, (k) =>
        arbId(k.appearanceId, COMPONENT_ID_POOL).map((appearanceId) => ({ ...k, appearanceId })),
      ),
      linkKinds: arbEach(decl.linkKinds, (k) =>
        arbId(k.appearanceId, LINK_ID_POOL).map((appearanceId) => ({ ...k, appearanceId })),
      ),
      rackKinds: arbEach(decl.rackKinds, (k) =>
        arbId(k.overviewAppearanceId, OVERVIEW_ID_POOL).map((overviewAppearanceId) => ({
          ...k,
          overviewAppearanceId,
        })),
      ),
    })
    .map((kinds) => ({ ...decl, ...kinds }));
}

/** The enabled Extensions' declarations in order, sometimes with one repeated at the end. */
const arbDeclarations: fc.Arbitrary<ExtensionDeclarationPublic[]> = arbPublicDeclarations()
  .chain((set) => fc.tuple(...set.declarations.map(arbRemapped)))
  .chain((decls) =>
    fc.tuple(
      fc.subarray(decls),
      fc.option(
        fc
          .nat({ max: decls.length - 1 })
          .chain((i) => arbRemapped(decls[i] as ExtensionDeclarationPublic)),
        { nil: undefined, freq: 4 },
      ),
    ),
  )
  .map(([enabled, repeated]) => (repeated === undefined ? enabled : [...enabled, repeated]));

// Azure names its zones by digits only, which the Zone_Label puts after the Region name.
const ZONES = [
  ...Array.from({ length: 15 }, (_, i) => `zone-${String.fromCharCode(111 - i)}`),
  "1",
  "2",
  "3",
];
const LEGEND_REGION = "westeurope";

const arbRows: fc.Arbitrary<LegendRow[] | undefined> = fc.option(
  fc.array(
    fc
      .option(fc.constantFrom(...ZONES), { nil: null })
      .map((zone) => ({ availabilityZone: zone, zoneLabel: zoneLabel(LEGEND_REGION, zone) })),
    { maxLength: 24 },
  ),
  { nil: undefined, freq: 4 },
);

const EXTENSION_POOL = [
  ...new Set([...REAL_CLIENT_PARTS.map((part) => part.extension), "Gen-A", "Gen-B", "Gen-C"]),
];

interface Case {
  readonly parts: readonly ClientExtensionPart[];
  readonly declarations: readonly ExtensionDeclarationPublic[];
  readonly stored: string | undefined;
  /** The enabled Extensions; undefined for those of every registered part. */
  readonly enabled: readonly string[] | undefined;
  readonly capabilities: CapabilitySet;
  readonly rows: LegendRow[] | undefined;
  /** The blocks of the open Data_Hall in hall order; undefined when none are passed. */
  readonly blocks: readonly LegendBlock[] | undefined;
}

/** The Rows and the blocks of a zoned Data_Hall, as `app/Shell.tsx` passes them. */
const arbZonedRowsAndBlocks: fc.Arbitrary<{ rows: LegendRow[]; blocks: LegendBlock[] }> =
  arbZonedDataHall({ maxRows: 16 }).map(({ dataHall, racksPerRow }) => {
    const geometry = placeHall(dataHall, { aisleWidth: DEFAULT_AISLE_WIDTH, racksPerRow });
    return {
      rows: [...geometry.rows.values()].map((r) => ({
        availabilityZone: r.availabilityZone,
        zoneLabel: r.zoneLabel,
      })),
      blocks: geometry.blocks,
    };
  });

/** Either independent Rows without blocks, or the Rows and blocks of one zoned Data_Hall. */
const arbRowsAndBlocks: fc.Arbitrary<{
  rows: LegendRow[] | undefined;
  blocks: readonly LegendBlock[] | undefined;
}> = fc.oneof(
  arbRows.map((rows) => ({ rows, blocks: undefined })),
  arbZonedRowsAndBlocks,
);

const arbCase: fc.Arbitrary<Case> = fc
  .record({
    parts: fc.array(arbClientPart, { maxLength: 5 }),
    declarations: arbDeclarations,
    stored: fc.oneof(
      { weight: 1, arbitrary: fc.constant(undefined) },
      { weight: 6, arbitrary: fc.constantFrom<string>(...COLOR_BY_MODES) },
      { weight: 1, arbitrary: fc.constantFrom(...UNKNOWN_COLOR_BY_MODE_IDS) },
    ),
    enabled: fc.option(fc.subarray(EXTENSION_POOL), { nil: undefined }),
    capabilities: fc.subarray(["vm-activity", "other-feature"] as FeatureId[]),
    hall: arbRowsAndBlocks,
  })
  .map(({ hall, ...rest }) => ({ ...rest, rows: hall.rows, blocks: hall.blocks }));

interface Setup {
  readonly declarations: readonly ExtensionDeclarationPublic[];
  readonly registry: ReturnType<typeof buildAppearanceRegistry>["registry"];
  readonly colorBy: ResolvedColorBy;
  readonly rows: LegendRow[] | undefined;
  readonly blocks: readonly LegendBlock[] | undefined;
}

function setup(c: Case): Setup {
  const { registry } = buildAppearanceRegistry(c.parts);
  const colorBy = resolveColorBy(
    c.stored,
    registry,
    c.enabled ?? registry.extensions,
    c.capabilities,
  );
  return { declarations: c.declarations, registry, colorBy, rows: c.rows, blocks: c.blocks };
}

/** The Legend entries of a setup, with its Rows and blocks. */
const entriesOf = (s: Setup): LegendEntry[] =>
  legendModel(s.declarations, s.registry, s.colorBy, s.rows, s.blocks);

// ---- The reference -----------------------------------------------------------------------------

interface Expected {
  readonly group: LegendGroup;
  readonly sampleId: string;
  readonly sample: unknown;
  /** Texts that the entry's name holds: its kind, value, or zone. */
  readonly nameHas: readonly string[];
}

/** The kinds of one category, each name once, the first declaration winning, as the renderer. */
function kindsOf<K extends { readonly name: KindName }>(
  decls: readonly ExtensionDeclarationPublic[],
  of: (decl: ExtensionDeclarationPublic) => readonly K[],
): K[] {
  const byName = new Map<KindName, K>();
  for (const decl of decls)
    for (const k of of(decl)) if (!byName.has(k.name)) byName.set(k.name, k);
  return [...byName.values()];
}

/** An Equipment appearance that the mode colours, or, without one, one that it does not. */
function probeAppearance(mode: ColorByModeRegistration | undefined): EquipmentAppearance {
  return { id: mode?.appearances[0] ?? "", faceStyle: "probe", statusLed: true };
}

function stepAt(scale: QuantityScale, value: number): number {
  const step = stepOf(scale, value, false);
  return step.kind === "step" ? step.step : -1;
}

function stepsOfScale(scale: QuantityScale): number {
  const step = stepOf(scale, 1, false);
  return step.kind === "step" ? step.steps : 0;
}

/** The least value that the renderer draws at step `s` or above, by bisection over `stepOf`. */
function boundary(scale: QuantityScale, s: number): number {
  if (stepAt(scale, 0) >= s) return 0;
  let hi = 1;
  while (stepAt(scale, hi) < s && hi < 2 ** 1000) hi *= 2;
  if (stepAt(scale, hi) < s) return Number.POSITIVE_INFINITY;
  let lo = 0;
  for (let i = 0; i < 4000; i += 1) {
    const mid = lo + (hi - lo) / 2;
    if (mid <= lo || mid >= hi) break;
    if (stepAt(scale, mid) >= s) hi = mid;
    else lo = mid;
  }
  return hi;
}

function reference(setupValue: Setup): Expected[] {
  const { declarations: decls, registry, colorBy, rows, blocks } = setupValue;
  const out: Expected[] = [];
  const equipmentKinds = kindsOf(decls, (d) => d.equipmentKinds);

  // Health_States with the Link pattern wherever a Link can be drawn.
  const links = kindsOf(decls, (d) => d.linkKinds).length > 0;
  for (const state of SEVERITY_ORDER) {
    out.push({
      group: "health",
      sampleId: `health:${state}`,
      sample: {
        kind: "health",
        state,
        colour: HEALTH_COLOURS[state],
        icon: HEALTH_ICON_SHAPE[state],
        iconIndex: HEALTH_ICON[state],
        ...(links ? { linkPattern: LINK_HEALTH_PATTERNS[state] } : {}),
      },
      nameHas: [state],
    });
  }

  // Equipment faces, the flat patterns, the Type_Accent, and the Power_Button.
  let power = false;
  const accented: string[] = [];
  const patterns = new Map<string, Expected & { kinds: string[] }>();
  for (const kind of equipmentKinds) {
    const content = faceContentOf(kind.name, decls, registry);
    const label = kindLabel(kind.name);
    const own = content.appearance.source === "appearance" ? content.appearance.appearance : null;
    // The Pattern_Zone tone in which the Face_Design painter paints the Kind_Tag plate.
    const tone = own?.patternTone ?? KIND_TAG_PLATE_COLOUR;
    if (content.typeAccent) accented.push(label);
    for (const feature of [
      ...(own?.shapeVariants ?? []).flatMap((v) => v.features),
      ...(own?.features ?? []),
    ]) {
      if (feature.legendName === undefined) continue;
      const known = patterns.get(feature.name);
      if (known !== undefined) {
        if (!known.kinds.includes(label)) known.kinds.push(label);
        continue;
      }
      patterns.set(feature.name, {
        group: "pattern",
        sampleId: `pattern:${feature.name}`,
        sample: { kind: "flat-pattern", feature, plate: content.plateColour, tone },
        nameHas: [feature.legendName],
        kinds: [label],
      });
    }
    if (content.appearance.source === "plain") {
      out.push({
        group: "equipment",
        sampleId: `plain-unit:${kind.name}`,
        sample: { kind: "plain-unit", plain: content.appearance.plain, plate: content.plateColour },
        nameHas: [label],
      });
    }
    if (content.marker !== undefined && content.marker.faces.length > 0) {
      out.push({
        group: "equipment",
        sampleId: `marker:${kind.name}`,
        sample: { kind: "face-marker", marker: content.marker, plate: content.plateColour, tone },
        nameHas: [label, content.marker.text, "pattern zone"],
      });
    }
    // Each marker variant: its own entry with its field condition.
    for (const variant of content.markerVariants) {
      out.push({
        group: "equipment",
        sampleId: `marker:${kind.name}:${variant.name}`,
        sample: { kind: "face-marker", marker: variant.marker, plate: content.plateColour, tone },
        nameHas: [label, variant.field, variant.marker.text, ...variant.values],
      });
    }
    if (content.powerFaces.length > 0) power = true;
  }
  if (accented.length > 0) {
    out.push({
      group: "equipment",
      sampleId: "type-accent",
      sample: { kind: "type-accent", palette: TYPE_ACCENT_PALETTE },
      nameHas: [...accented, "provider type", "name stem"],
    });
  }
  for (const { kinds, ...entry } of patterns.values()) {
    out.push({ ...entry, nameHas: [...entry.nameHas, ...kinds] });
  }
  if (power) {
    for (const state of POWER_STATES) {
      for (const step of state === "Running" ? ([1, 2, 3] as const) : ([1] as const)) {
        const ring = ringForm(state, step);
        out.push({
          group: "power",
          sampleId: state === "Running" ? `power:${state}:${step}` : `power:${state}`,
          sample: {
            kind: "power",
            indicator: POWER_INDICATORS[state],
            ring,
            ringColour: ringColour(ring),
            ...(ring.form === "Pending" ? { pulse: PENDING_PULSE_LEVELS } : {}),
            cap: POWER_CAP_COLOURS.cap,
          },
          nameHas: [POWER_INDICATORS[state].label, POWER_INDICATORS[state].symbol],
        });
      }
    }
  }

  // Components: the plain marker, or the cue symbol drawn for each value of the cue's field.
  for (const kind of kindsOf(decls, (d) => d.componentKinds)) {
    const resolved = resolveAppearance({ category: "component", kind }, registry);
    const label = kindLabel(kind.name);
    if (resolved.source === "plain") {
      out.push({
        group: "component",
        sampleId: `plain-marker:${kind.name}`,
        sample: { kind: "plain-marker", plain: resolved.plain },
        nameHas: [label],
      });
      continue;
    }
    const cue = resolved.appearance.stateCue;
    if (cue === undefined) continue;
    for (const value of Object.keys(cue.symbols)) {
      const symbol = cueSymbolOf(cue, { [cue.field]: value });
      if (symbol === undefined) continue;
      out.push({
        group: "component",
        sampleId: `state-cue:${kind.name}:${value}`,
        sample: { kind: "state-cue", symbol, glyph: CUE_GLYPHS[symbol] },
        nameHas: [label, value],
      });
    }
  }

  // Links: the plain line, or the down-dash, the widths, and the tier cue.
  for (const kind of kindsOf(decls, (d) => d.linkKinds)) {
    const resolved = resolveAppearance({ category: "link", kind }, registry);
    const label = kindLabel(kind.name);
    if (resolved.source === "plain") {
      out.push({
        group: "link",
        sampleId: `plain-line:${kind.name}`,
        sample: { kind: "plain-line", plain: resolved.plain, pixelWidth: PLAIN_LINE_PIXEL_WIDTH },
        nameHas: [label],
      });
      continue;
    }
    const { downField, widthBy, tierCue, beads } = resolved.appearance;
    if (downField !== undefined) {
      out.push({
        group: "link",
        sampleId: `down-dash:${kind.name}`,
        sample: { kind: "down-dash", dash: LINK_DOWN_DASH },
        nameHas: [label, String(downField.value)],
      });
    }
    if (widthBy !== undefined) {
      const width = (id: string, fields: Record<string, number>): Expected => ({
        group: "link",
        sampleId: `link-width:${kind.name}:${id}`,
        sample: {
          kind: "link-width",
          width: linkWidthOf(widthBy, fields),
          minPixels: LINK_MIN_PIXEL_WIDTH,
        },
        nameHas: [label],
      });
      widthBy.steps.forEach((step, i) => {
        out.push(width(String(i), { [widthBy.field]: step.upTo }));
      });
      out.push(width("above", { [widthBy.field]: Number.MAX_VALUE }));
      out.push(width("missing", {}));
    }
    const ends = equipmentKinds.filter((k) =>
      linkHasTierCue(tierCue, [k.appearanceId, k.appearanceId]),
    );
    if (ends.length > 0) {
      out.push({
        group: "link",
        sampleId: `tier-cue:${kind.name}`,
        sample: { kind: "tier-cue", sleeve: LINK_TIER_SLEEVE },
        nameHas: [label, ...ends.map((k) => kindLabel(k.name))],
      });
    }
    if (beads !== undefined) {
      out.push({
        group: "link",
        sampleId: `link-beads:${kind.name}`,
        sample: { kind: "link-beads", beads },
        nameHas: [label],
      });
    }
  }

  // Rack_Looks with their Overview_Map cells.
  for (const kind of kindsOf(decls, (d) => d.rackKinds)) {
    const look = resolveRackLook(registry, kind);
    const cell = resolveAppearance({ category: "overview", kind }, registry);
    out.push({
      group: "rack",
      sampleId: `rack:${kind.name}`,
      sample:
        cell.source === "plain"
          ? { kind: "rack-look", look, cellLabel: cell.plain.label }
          : { kind: "rack-look", look },
      nameHas: [kindLabel(kind.name)],
    });
  }

  // The aisles, as `decoration-layer.ts` tiles them.
  out.push(
    {
      group: "aisle",
      sampleId: "aisle:cold",
      sample: { kind: "aisle", aisle: "cold", colour: HALL_COLOURS.coldAisle, perforated: true },
      nameHas: [],
    },
    {
      group: "aisle",
      sampleId: "aisle:hot",
      sample: { kind: "aisle", aisle: "hot", colour: HALL_COLOURS.hotAisle, perforated: false },
      nameHas: [],
    },
  );

  // One Block_Mark per block in hall order, tinted as the floor, Rack tops, and map draw it.
  const blockZoneTints = availabilityZoneTints(rows ?? []);
  for (const block of blocks ?? []) {
    out.push({
      group: "block",
      sampleId: `block:${block.id}`,
      sample: {
        kind: "block-mark",
        tint: blockTintOf(block, blockZoneTints),
        outlineWidth: BLOCK_OUTLINE_WIDTH,
        floor: HALL_COLOURS.floorTile,
      },
      nameHas: [blockText(block)],
    });
  }

  // The Free_Rack_Position outline and the Landing_Mark, as the floor layers draw them.
  out.push(
    {
      group: "floor",
      sampleId: "floor:free-rack-position",
      sample: {
        kind: "free-rack",
        outline: HALL_COLOURS.freeRackOutline,
        floor: HALL_COLOURS.floorTile,
        width: FREE_RACK_OUTLINE_WIDTH,
        inset: FREE_RACK_OUTLINE_INSET,
      },
      nameHas: [],
    },
    {
      group: "floor",
      sampleId: "floor:landing-mark",
      sample: {
        kind: "landing-mark",
        colour: LANDING_MARK_COLOUR,
        floor: HALL_COLOURS.floorTile,
        innerRadius: LANDING_MARK_INNER_RADIUS,
        outerRadius: LANDING_MARK_OUTER_RADIUS,
      },
      nameHas: [],
    },
  );

  // The highlight styles; Association_Kinds, then Link_Kinds, of each declaration take the ranks.
  const highlight = (id: string, style: unknown, nameHas: readonly string[] = []): Expected => ({
    group: "highlight",
    sampleId: `highlight:${id}`,
    sample: { kind: "highlight", style },
    nameHas,
  });
  out.push(
    highlight("selected", SELECTED_STYLE),
    highlight("selected-heavy", SELECTED_HEAVY_STYLE),
    highlight("hover", HOVER_STYLE),
    highlight("focus", FOCUS_STYLE),
    highlight("see-through", seeThroughStyle(SELECTED_STYLE)),
    highlight("change-pulse", CHANGE_PULSE_STYLE),
  );
  const ranked: string[] = [];
  for (const decl of decls) {
    const groups = [
      ["association", decl.associationKinds],
      ["link", decl.linkKinds],
    ] as const;
    for (const [category, kinds] of groups) {
      for (const kind of kinds) {
        const id = `${category}:${kind.name}`;
        if (ranked.includes(id)) continue;
        out.push(
          highlight(`association:${id}`, associationStyle(ranked.length), [kindLabel(kind.name)]),
        );
        ranked.push(id);
      }
    }
  }
  out.push(highlight("summary", SUMMARY_STYLE));

  // The gauges that the active quantity mode outlines.
  if (colorBy.kind === "quantity") {
    const { mode } = colorBy;
    const seen = new Set<string>();
    for (const kind of equipmentKinds) {
      const resolved = resolveAppearance({ category: "equipment", kind }, registry);
      if (resolved.source !== "appearance") continue;
      const appearance = resolved.appearance;
      if (seen.has(appearance.id)) continue;
      seen.add(appearance.id);
      if (!mode.appearances.includes(appearance.id) || !gaugesDrawn(appearance)) continue;
      const onField = (appearance.gauges ?? []).filter((g) => g.field === mode.field);
      onField.forEach((gauge, i) => {
        out.push({
          group: "gauge",
          sampleId: `gauge:${appearance.id}:${gauge.field}${i === 0 ? "" : `:${i + 1}`}`,
          sample: {
            kind: "gauge",
            gauge,
            steps: stepsOfScale(gauge.scale),
            outlinePixels: gaugeOutlinePixels(0, true),
          },
          nameHas: [kindLabel(kind.name), gauge.label],
        });
      });
    }
  }

  // The palette of the active mode.
  const step = (id: string, colour: string, nameHas: readonly string[]): Expected => ({
    group: "palette",
    sampleId: `palette:${id}`,
    sample: { kind: "palette-step", colour },
    nameHas,
  });
  if (colorBy.kind === "availability-zone") {
    const probe = probeAppearance(undefined);
    const tints = availabilityZoneTints(rows ?? []);
    const zones = [...new Set((rows ?? []).flatMap((r) => r.availabilityZone ?? []))];
    if (zones.length > 0) {
      for (const zone of zones) {
        const colour = faceColourFor(colorBy, { appearance: probe, availabilityZone: zone }, tints);
        // The entry names the zone by its Zone_Label (hall-polish Requirement 41, criterion 7).
        const label = (rows ?? []).find((r) => r.availabilityZone === zone)?.zoneLabel ?? zone;
        out.push(step(`zone:${zone}`, colour, [label]));
      }
    } else {
      AVAILABILITY_ZONE_TINTS.forEach((tint, i) => {
        out.push(step(`tint:${i}`, tint, []));
      });
    }
    const neutral = faceColourFor(colorBy, { appearance: probe, availabilityZone: null }, tints);
    out.push(step("neutral", neutral, []));
  }
  if (colorBy.kind === "quantity") {
    const { mode } = colorBy;
    const steps = stepsOfScale(mode.scale);
    const palette = stepPalette(Math.min(steps + 1, STEP_PALETTE_MAX));
    palette.forEach((colour, c) => {
      out.push(step(String(c), colour, [`${mode.label}: `]));
    });
    const neutral = faceColourFor(colorBy, {
      appearance: probeAppearance(mode),
      fields: {},
      availabilityZone: null,
    });
    out.push(step("neutral", neutral, [`${mode.label}: `]));
  }

  return out;
}

// ---- Comparison --------------------------------------------------------------------------------

const keyOf = (e: { readonly sampleId: string; readonly sample: unknown }): string =>
  `${e.sampleId}\u0000${JSON.stringify(e.sample)}`;

const sortedCues = (entries: readonly { sampleId: string; sample: unknown }[]) =>
  [...entries]
    .map(({ sampleId, sample }) => ({ sampleId, sample }))
    .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));

function checkGroup(group: LegendGroup, c: Case): void {
  const s = setup(c);
  const actual = entriesOf(s).filter((e) => e.group === group);
  const expected = reference(s).filter((e) => e.group === group);
  expect(sortedCues(actual)).toEqual(sortedCues(expected));
  // The blocks keep hall order.
  if (group === "block") {
    expect(actual.map((e) => e.sampleId)).toEqual(expected.map((e) => e.sampleId));
  }
  for (const e of expected) {
    const entry = actual.find((a) => a.sampleId === e.sampleId);
    for (const text of e.nameHas) expect(entry?.name).toContain(text);
  }
}

// ---- Step values -------------------------------------------------------------------------------

const PREFIX_FACTORS: Readonly<Record<string, number>> = {
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  Ei: 1024 ** 6,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
};

/** Checks that `text` names `expected` on `scale`, to the two decimals that the Legend shows. */
function expectValueText(text: string, scale: QuantityScale, expected: number): void {
  const m = /^(\d+(?:\.\d+)?)(?: (Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E))?(%)?$/.exec(text);
  expect(m, `value text "${text}"`).not.toBeNull();
  if (m === null) return;
  expect(m[3] === "%", `percent sign in "${text}"`).toBe(scale.kind === "percent");
  const unit = m[2] === undefined ? 1 : (PREFIX_FACTORS[m[2]] as number);
  const value = Number(m[1]) * unit;
  const tolerance = 0.0051 * unit + 1e-9 * Math.abs(expected);
  expect(
    Math.abs(value - expected),
    `"${text}" against the step boundary ${expected}`,
  ).toBeLessThanOrEqual(tolerance);
}

const RANGE = /^(?:(any value)|below (.+)|(.+) to below (.+)|(.+) or more)$/;

function checkQuantityPalette(c: Case): void {
  const s = setup(c);
  if (s.colorBy.kind !== "quantity") return;
  const { mode } = s.colorBy;
  const scale = mode.scale;
  const steps = stepsOfScale(scale);
  const entries = entriesOf(s).filter((e) => e.group === "palette");
  const neutral = entries.at(-1);
  expect(neutral?.sampleId).toBe("palette:neutral");
  const stepEntries = entries.slice(0, -1);
  const length = Math.min(steps + 1, STEP_PALETTE_MAX);
  expect(stepEntries).toHaveLength(length);

  const bounds = new Map<number, number>([[0, 0]]);
  const bound = (n: number): number => {
    let b = bounds.get(n);
    if (b === undefined) {
      b = boundary(scale, n);
      bounds.set(n, b);
    }
    return b;
  };
  const probe = probeAppearance(mode);

  stepEntries.forEach((entry: LegendEntry, colourIndex) => {
    const lo = colourIndex;
    const hi = colourIndex === length - 1 ? steps : colourIndex;
    const prefix = `${mode.label}: `;
    expect(entry.name.startsWith(prefix), entry.name).toBe(true);
    const m = RANGE.exec(entry.name.slice(prefix.length));
    expect(m, `range text "${entry.name}"`).not.toBeNull();
    if (m === null) return;
    if (lo === 0 && hi >= steps) {
      expect(m[1], entry.name).toBe("any value");
    } else if (lo === 0) {
      expect(m[2], entry.name).toBeDefined();
      expectValueText(m[2] as string, scale, bound(hi + 1));
    } else if (hi >= steps) {
      expect(m[5], entry.name).toBeDefined();
      expectValueText(m[5] as string, scale, bound(lo));
    } else {
      expect(m[3], entry.name).toBeDefined();
      expectValueText(m[3] as string, scale, bound(lo));
      expectValueText(m[4] as string, scale, bound(hi + 1));
    }
    // A value inside the entry's steps takes the entry's colour on every face the mode colours.
    const from = bound(lo);
    const to = hi >= steps ? Number.POSITIVE_INFINITY : bound(hi + 1);
    if (mode.appearances.length > 0 && from < to && Number.isFinite(from)) {
      const colour = faceColourFor(s.colorBy, {
        appearance: probe,
        fields: { [mode.field]: from },
        availabilityZone: null,
      });
      expect(entry.sample).toEqual({ kind: "palette-step", colour });
    }
  });
  expect(neutral?.name.startsWith(`${mode.label}: `)).toBe(true);
}

// ---- The property ------------------------------------------------------------------------------

describe("Property 20: The Legend equals the drawable cues", () => {
  for (const group of LEGEND_GROUPS) {
    it(`lists exactly the drawable ${group} cues, each from its drawing table and named`, () => {
      fc.assert(
        fc.property(arbCase, (c) => {
          checkGroup(group, c);
        }),
        RUNS,
      );
    });
  }

  it("names the value of each step of a quantity palette, in step order, coloured as drawn", () => {
    fc.assert(
      fc.property(arbCase, (c) => {
        checkQuantityPalette(c);
      }),
      RUNS,
    );
  });

  it("gives every entry a text name and a sample identifier of its own, in group order", () => {
    fc.assert(
      fc.property(arbCase, (c) => {
        const s = setup(c);
        const entries = entriesOf(s);
        for (const entry of entries) expect(entry.name.trim().length).toBeGreaterThan(0);
        expect(new Set(entries.map((e) => e.sampleId)).size).toBe(entries.length);
        const ranks = entries.map((e) => LEGEND_GROUPS.indexOf(e.group));
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
      }),
      RUNS,
    );
  });
});
