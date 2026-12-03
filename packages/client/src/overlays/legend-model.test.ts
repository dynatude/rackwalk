// Unit tests of the Legend model (hall-polish tasks.md, task 22.1; design choice 17; Requirement 4,
// criterion 14; Requirement 12, criteria 2, 3, 6). Property 20 is task 22.2.
import type { ExtensionDeclarationPublic, KindName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_PUBLIC_DECLARATION } from "../../test/support/arb/declarations.js";
import {
  COMPUTE_CLIENT_PART,
  VCPU_GAUGE,
  VM_MARKER,
  VM_PATTERN_TONE,
} from "../extensions/compute/appearances.js";
import {
  GENERIC_APPEARANCE_IDS,
  GENERIC_CLIENT_PART,
  GENERIC_EXTENSION_NAME,
  GENERIC_KIND_TAG,
  SEALED_PATTERN_TONE,
  SEALED_UNIT_PATTERNS,
  STORAGE_KIND_TAG,
} from "../extensions/generic/appearances.js";
import {
  RESOURCE_CATEGORIES,
  RESOURCE_CATEGORY_LABELS,
} from "../extensions/generic/resource-categories.js";
import {
  CONNECTION_STATE_SYMBOLS,
  LINK_STATE_SYMBOLS,
  NETWORK_APPEARANCE_IDS,
  NETWORK_CLIENT_PART,
  SWITCH_MARKER,
  SWITCH_PATTERN_TONE,
  VIRTUAL_SWITCH_MARKER,
} from "../extensions/network/appearances.js";
import type { BlockId } from "../geometry/blocks.js";
import { POWER_INDICATORS, POWER_STATES } from "../panels/panel-content.js";
import {
  buildAppearanceRegistry,
  type ClientExtensionPart,
  EMPTY_APPEARANCE_REGISTRY,
} from "../render-model/appearances.js";
import { BLOCK_OUTLINE_WIDTH } from "../render-model/block-marks.js";
import {
  AVAILABILITY_ZONE_TINTS,
  type ResolvedColorBy,
  resolveColorBy,
  stepPalette,
} from "../render-model/color-by.js";
import { PLATE_COLOURS } from "../render-model/face-furniture.js";
import {
  FREE_RACK_OUTLINE_INSET,
  FREE_RACK_OUTLINE_WIDTH,
  LANDING_MARK_COLOUR,
  LANDING_MARK_INNER_RADIUS,
  LANDING_MARK_OUTER_RADIUS,
} from "../render-model/floor-marks.js";
import {
  associationStyle,
  SELECTED_HEAVY_STYLE,
  SELECTED_STYLE,
  SUMMARY_STYLE,
  seeThroughStyle,
} from "../render-model/highlight-instances.js";
import { LINK_DOWN_DASH, LINK_HEALTH_PATTERNS } from "../render-model/link-instances.js";
import {
  PENDING_PULSE_LEVELS,
  POWER_CAP_COLOURS,
  RING_COLOURS,
  ringColour,
  ringForm,
} from "../render-model/power-button.js";
import { CUE_GLYPHS } from "../render-model/state-cues.js";
import { TYPE_ACCENT_PALETTE, TYPE_CODE_TABLE } from "../render-model/type-code.js";
import { LEGEND_GROUPS, type LegendBlock, type LegendEntry, legendModel } from "./legend-model.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "./palette.js";

const k = (name: string) => name as KindName;

/** The Network_Extension's public part, with the appearance identifiers of its client part. */
const NETWORK: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [
    { name: k("Switch"), fields: [], features: [] },
    { name: k("Network"), fields: [], features: [] },
  ],
  equipmentKinds: [
    {
      name: k("Switch_Equipment"),
      height: 1,
      appearanceId: NETWORK_APPEARANCE_IDS.switchEquipment,
    },
  ],
  rackKinds: [
    { name: k("Network_Rack"), overviewAppearanceId: NETWORK_APPEARANCE_IDS.networkRack },
  ],
  componentKinds: [
    {
      name: k("Network_Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: NETWORK_APPEARANCE_IDS.networkPort,
      fields: [{ name: "linkState", label: "Link state" }],
      features: [],
    },
    {
      name: k("Virtual_Interface"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: NETWORK_APPEARANCE_IDS.virtualInterface,
      fields: [{ name: "connectionState", label: "Connection state" }],
      features: [],
    },
  ],
  linkKinds: [
    {
      name: k("Network_Cable"),
      route: "overhead-trays",
      appearanceId: NETWORK_APPEARANCE_IDS.networkCable,
      fields: [{ name: "speedMbps", label: "Speed (Mbps)" }],
      features: [],
    },
  ],
  associationKinds: [
    { name: k("Network_Membership"), membershipGroupEntityKind: k("Network"), features: [] },
  ],
  viewLayer: "Network",
  operations: [],
};

const COMPUTE = [COMPUTE_PUBLIC_DECLARATION];
const COMPUTE_REGISTRY = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
const BOTH_REGISTRY = buildAppearanceRegistry([COMPUTE_CLIENT_PART, NETWORK_CLIENT_PART]).registry;
const NONE: ResolvedColorBy = { kind: "none" };

const ids = (entries: readonly LegendEntry[], group?: string): string[] =>
  entries.filter((e) => group === undefined || e.group === group).map((e) => e.sampleId);
const byId = (entries: readonly LegendEntry[], id: string): LegendEntry => {
  const entry = entries.find((e) => e.sampleId === id);
  if (entry === undefined) throw new Error(`no entry ${id}`);
  return entry;
};

describe("legendModel (Req 12.2, 12.3, 12.6)", () => {
  it("lists the Compute_Extension's cues from the drawing tables", () => {
    const entries = legendModel(COMPUTE, COMPUTE_REGISTRY, NONE);

    // Each Health_State with its colour and icon; no Link pattern without a Link_Kind.
    expect(ids(entries, "health")).toEqual([
      "health:Critical",
      "health:Degraded",
      "health:Unknown",
      "health:Healthy",
    ]);
    expect(byId(entries, "health:Critical").sample).toEqual({
      kind: "health",
      state: "Critical",
      colour: HEALTH_COLOURS.Critical,
      icon: "cross",
      iconIndex: 2,
    });

    // The VM_Marker in its Pattern_Zone tone, and the Type_Accent that every VM_Server carries;
    // the Host_Server has an appearance and no marker, so no plain unit is listed.
    expect(ids(entries, "equipment")).toEqual(["marker:VM_Server", "type-accent"]);
    expect(byId(entries, "marker:VM_Server").sample).toMatchObject({
      marker: VM_MARKER,
      tone: VM_PATTERN_TONE,
    });
    expect(byId(entries, "marker:VM_Server").name).toContain("at the left of the pattern zone");
    // One Type_Accent line for the palette, not each type (hall-polish Req 46.1, 46.2).
    const accent = byId(entries, "type-accent");
    expect(accent.sample).toEqual({ kind: "type-accent", palette: TYPE_ACCENT_PALETTE });
    expect(accent.name).toContain("one colour means one provider type or one name stem");
    // No flat pattern: no Compute appearance names one.
    expect(ids(entries, "pattern")).toEqual([]);

    // Each Power_State symbol on the Power_Button cap with its Ring_Form, Running at each of the
    // three Activity_Steps (hall-polish Req 46.1).
    expect(ids(entries, "power")).toEqual([
      "power:Running:1",
      "power:Running:2",
      "power:Running:3",
      ...POWER_STATES.filter((s) => s !== "Running").map((s) => `power:${s}`),
    ]);
    for (const step of [1, 2, 3] as const) {
      const ring = ringForm("Running", step);
      expect(byId(entries, `power:Running:${step}`).sample).toEqual({
        kind: "power",
        indicator: POWER_INDICATORS.Running,
        ring,
        ringColour: ringColour(ring),
        cap: POWER_CAP_COLOURS.cap,
      });
      expect(byId(entries, `power:Running:${step}`).name).toContain(`activity step ${step} of 3`);
    }
    expect(byId(entries, "power:Stopped").sample).toMatchObject({
      indicator: POWER_INDICATORS.Stopped,
      ring: { form: "Dim" },
      ringColour: RING_COLOURS.dim,
    });
    expect(byId(entries, "power:Pending").sample).toMatchObject({
      ring: { form: "Pending" },
      pulse: PENDING_PULSE_LEVELS,
    });

    // The floor marks, from the tables that the decoration and landing-mark layers draw from.
    expect(ids(entries, "floor")).toEqual(["floor:free-rack-position", "floor:landing-mark"]);
    expect(byId(entries, "floor:free-rack-position").sample).toEqual({
      kind: "free-rack",
      outline: HALL_COLOURS.freeRackOutline,
      floor: HALL_COLOURS.floorTile,
      width: FREE_RACK_OUTLINE_WIDTH,
      inset: FREE_RACK_OUTLINE_INSET,
    });
    expect(byId(entries, "floor:landing-mark").sample).toEqual({
      kind: "landing-mark",
      colour: LANDING_MARK_COLOUR,
      floor: HALL_COLOURS.floorTile,
      innerRadius: LANDING_MARK_INNER_RADIUS,
      outerRadius: LANDING_MARK_OUTER_RADIUS,
    });

    // The Rack_Looks with their Overview_Map cells, the aisles, and the highlight styles.
    expect(ids(entries, "rack")).toEqual(["rack:Host_Rack", "rack:VM_Rack"]);
    expect(byId(entries, "rack:VM_Rack").sample).toEqual({
      kind: "rack-look",
      look: {
        kindName: "VM_Rack",
        source: "appearance",
        frameTint: "#3b313f",
        band: { outline: "double", pattern: "none" },
      },
    });
    expect(ids(entries, "aisle")).toEqual(["aisle:cold", "aisle:hot"]);
    expect(ids(entries, "highlight")).toEqual([
      "highlight:selected",
      "highlight:selected-heavy",
      "highlight:hover",
      "highlight:focus",
      "highlight:see-through",
      "highlight:change-pulse",
      "highlight:association:association:Hosting_Association",
      "highlight:summary",
    ]);
    expect(byId(entries, "highlight:selected-heavy").sample).toEqual({
      kind: "highlight",
      style: SELECTED_HEAVY_STYLE,
    });
    expect(byId(entries, "highlight:see-through").sample).toEqual({
      kind: "highlight",
      style: seeThroughStyle(SELECTED_STYLE),
    });
    expect(byId(entries, "highlight:summary").sample).toEqual({
      kind: "highlight",
      style: SUMMARY_STYLE,
    });

    // No component, link, gauge, or palette entry under None.
    for (const group of ["component", "link", "gauge", "palette"]) {
      expect(ids(entries, group)).toEqual([]);
    }
  });

  it("gives every entry a text name and a sample identifier of its own", () => {
    const entries = legendModel([...COMPUTE, NETWORK], BOTH_REGISTRY, NONE);
    expect(new Set(ids(entries)).size).toBe(entries.length);
    for (const entry of entries) expect(entry.name.trim().length).toBeGreaterThan(0);
  });

  it("lists the plain fallbacks that the declarations use, and only those", () => {
    const entries = legendModel([NETWORK], EMPTY_APPEARANCE_REGISTRY, NONE);
    expect(ids(entries, "equipment")).toEqual(["plain-unit:Switch_Equipment"]);
    expect(ids(entries, "component")).toEqual([
      "plain-marker:Network_Port",
      "plain-marker:Virtual_Interface",
    ]);
    expect(ids(entries, "link")).toEqual(["plain-line:Network_Cable"]);
    expect(byId(entries, "rack:Network_Rack").sample).toMatchObject({
      kind: "rack-look",
      look: { source: "plain", frameTint: HALL_COLOURS.rackFrame },
      cellLabel: "Network_Rack",
    });
    // No Power_Indicator without an Equipment_Kind that shows it.
    expect(ids(entries, "power")).toEqual([]);
    // A Link_Kind is declared, so each Health_State carries its Link pattern.
    expect(byId(entries, "health:Degraded").sample).toMatchObject({
      linkPattern: LINK_HEALTH_PATTERNS.Degraded,
    });
    // Nothing of the Compute_Extension, which is not enabled.
    expect(ids(entries).some((id) => id.includes("VM_"))).toBe(false);
  });

  it("lists the Network_Extension's state cues, down-dash, widths, tier cue, and highlights", () => {
    const entries = legendModel([...COMPUTE, NETWORK], BOTH_REGISTRY, NONE);
    expect(ids(entries, "equipment")).toEqual([
      "marker:VM_Server",
      "marker:Switch_Equipment",
      "marker:Switch_Equipment:subnet",
      "marker:Switch_Equipment:virtual-network",
      "type-accent",
    ]);
    // The Switch Kind_Tags stand in the Switch's Pattern_Zone tone (hall-polish Req 32.4).
    expect(byId(entries, "marker:Switch_Equipment:subnet").sample).toMatchObject({
      tone: SWITCH_PATTERN_TONE,
    });
    // The Switch's shape features name no Legend pattern.
    expect(ids(entries, "pattern")).toEqual([]);
    expect(byId(entries, "marker:Switch_Equipment").sample).toMatchObject({
      marker: SWITCH_MARKER,
    });
    // The subnet and virtual-network Face_Designs each carry the Kind_Tag VSW (hall-polish Req 34.2, 34.3).
    for (const [variant, value] of [
      ["subnet", "subnet"],
      ["virtual-network", "virtual network"],
    ] as const) {
      const entry = byId(entries, `marker:Switch_Equipment:${variant}`);
      expect(entry.sample).toMatchObject({ marker: VIRTUAL_SWITCH_MARKER });
      expect(entry.name).toContain(`whose represents is "${value}"`);
    }
    expect(ids(entries, "component")).toEqual([
      ...Object.keys(LINK_STATE_SYMBOLS).map((v) => `state-cue:Network_Port:${v}`),
      ...Object.keys(CONNECTION_STATE_SYMBOLS).map((v) => `state-cue:Virtual_Interface:${v}`),
    ]);
    const [downValue, downSymbol] = Object.entries(LINK_STATE_SYMBOLS)[1] ?? [];
    if (downValue === undefined || downSymbol === undefined) throw new Error("no Link_State");
    const cue = byId(entries, `state-cue:Network_Port:${downValue}`);
    expect(cue.name).toBe(`Network Port: Link state ${downValue}`);
    expect(cue.sample).toEqual({
      kind: "state-cue",
      symbol: downSymbol,
      glyph: CUE_GLYPHS[downSymbol as keyof typeof CUE_GLYPHS],
    });

    expect(ids(entries, "link")).toEqual([
      "down-dash:Network_Cable",
      "link-width:Network_Cable:0",
      "link-width:Network_Cable:1",
      "link-width:Network_Cable:2",
      "link-width:Network_Cable:above",
      "link-width:Network_Cable:missing",
      "tier-cue:Network_Cable",
    ]);
    expect(byId(entries, "down-dash:Network_Cable").sample).toEqual({
      kind: "down-dash",
      dash: LINK_DOWN_DASH,
    });
    expect(byId(entries, "link-width:Network_Cable:0").name).toBe(
      "Network Cable: Speed (Mbps) up to 1000",
    );
    expect(byId(entries, "link-width:Network_Cable:above").sample).toMatchObject({ width: 0.01 });
    expect(byId(entries, "tier-cue:Network_Cable").name).toBe(
      "Network Cable: sleeve bands where both ends are Switch Equipment",
    );

    // Association_Kinds, then Link_Kinds, of each declaration in order, as the renderer ranks them.
    const highlights = entries.filter((e) => e.sampleId.startsWith("highlight:association:"));
    expect(highlights.map((e) => e.sample)).toEqual(
      [0, 1, 2].map((rank) => ({
        kind: "highlight",
        style: associationStyle(rank),
      })),
    );
    expect(highlights.map((e) => e.sampleId)).toEqual([
      "highlight:association:association:Hosting_Association",
      "highlight:association:association:Network_Membership",
      "highlight:association:link:Network_Cable",
    ]);
  });
});

describe("legendModel marker variants (network-topology task 18.5; Req 10.12)", () => {
  it("lists each marker variant as its own face-marker entry with its field condition", () => {
    const variant = {
      name: "virtual-switch",
      field: "represents",
      values: ["subnet", "virtual network"],
      marker: {
        pattern: "dashed-port-row-band",
        weight: "bold",
        text: "VSW",
        faces: ["front", "rear"],
      },
    } as const;
    const part: ClientExtensionPart = {
      ...NETWORK_CLIENT_PART,
      appearances: {
        ...NETWORK_CLIENT_PART.appearances,
        equipment: (NETWORK_CLIENT_PART.appearances.equipment ?? []).map((a) =>
          a.id === NETWORK_APPEARANCE_IDS.switchEquipment
            ? { ...a, marker: SWITCH_MARKER, markerVariants: [variant] }
            : a,
        ),
      },
    };
    const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART, part]).registry;
    const entries = legendModel([...COMPUTE, NETWORK], registry, NONE);
    expect(ids(entries, "equipment")).toEqual([
      "marker:VM_Server",
      "marker:Switch_Equipment",
      "marker:Switch_Equipment:virtual-switch",
      "type-accent",
    ]);
    const entry = byId(entries, "marker:Switch_Equipment:virtual-switch");
    expect(entry.sample).toMatchObject({ kind: "face-marker", marker: variant.marker });
    expect(entry.name).toContain('whose represents is "subnet" or "virtual network"');
    expect(entry.name).toContain('"VSW" with a band of port outlines with dashed edges');
    expect(byId(entries, "marker:Switch_Equipment").sample).toMatchObject({
      marker: SWITCH_MARKER,
    });
  });
});

describe("legendModel storage marker (generic-resources Req 12.2)", () => {
  /** The Generic_Extension's public part, with the Equipment_Kinds and Rack_Kinds of its client part. */
  const GENERIC: ExtensionDeclarationPublic = {
    name: GENERIC_EXTENSION_NAME,
    entityKinds: [
      { name: k("Generic_Resource"), fields: [], features: [] },
      { name: k("Storage_Resource"), fields: [], features: [] },
    ],
    equipmentKinds: [
      { name: k("Generic_Equipment"), height: 1, appearanceId: GENERIC_APPEARANCE_IDS.equipment },
      {
        name: k("Storage_Equipment"),
        height: 1,
        appearanceId: GENERIC_APPEARANCE_IDS.storageEquipment,
      },
    ],
    rackKinds: [
      { name: k("Generic_Rack"), overviewAppearanceId: GENERIC_APPEARANCE_IDS.rack },
      { name: k("Storage_Rack"), overviewAppearanceId: GENERIC_APPEARANCE_IDS.storageRack },
    ],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    viewLayer: "Generic",
    operations: [],
  };

  it("lists the double-border Kind_Tag with its words beside the single-border one (hall-polish Req 33.5)", () => {
    const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART]).registry;
    const entries = legendModel([...COMPUTE, GENERIC], registry, NONE);
    expect(ids(entries, "equipment")).toEqual([
      "marker:VM_Server",
      "marker:Generic_Equipment",
      "marker:Storage_Equipment",
      "type-accent",
    ]);
    const storage = byId(entries, "marker:Storage_Equipment");
    expect(storage.sample).toMatchObject({
      kind: "face-marker",
      marker: STORAGE_KIND_TAG,
      tone: SEALED_PATTERN_TONE,
    });
    expect(storage.name).toContain('"STO" with a tag plate with a double border');
    const generic = byId(entries, "marker:Generic_Equipment");
    expect(generic.sample).toMatchObject({ kind: "face-marker", marker: GENERIC_KIND_TAG });
    expect(generic.name).toContain('"RES" with a tag plate with a single border');
    // The Type_Code rule, without listing any provider type (hall-polish Req 46.2).
    expect(generic.name).toContain("the letters are its type code");
    for (const type of TYPE_CODE_TABLE.keys()) expect(generic.name).not.toContain(type);
    expect(byId(entries, "type-accent").name).toContain(
      "VM Server and Generic Equipment and Storage Equipment",
    );
  });

  it("lists the ten flat patterns once each with their Resource_Category names (hall-polish Req 46.1)", () => {
    const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART, GENERIC_CLIENT_PART]).registry;
    const entries = legendModel([...COMPUTE, GENERIC], registry, NONE);
    const patterns = entries.filter((e) => e.group === "pattern");
    expect(patterns.map((e) => e.sampleId).sort()).toEqual(
      RESOURCE_CATEGORIES.map((c) => `pattern:pattern-${c}`).sort(),
    );
    for (const category of RESOURCE_CATEGORIES) {
      const entry = byId(entries, `pattern:pattern-${category}`);
      expect(entry.sample).toEqual({
        kind: "flat-pattern",
        feature: SEALED_UNIT_PATTERNS[category],
        plate: PLATE_COLOURS.appearance,
        tone: SEALED_PATTERN_TONE,
      });
      expect(entry.name).toMatch(new RegExp(`^${RESOURCE_CATEGORY_LABELS[category]}: `));
      expect(entry.name).toContain("Generic Equipment and Storage Equipment");
    }
  });
});

describe("legendModel Link beads (network-topology task 18.6; Req 10.13, 10.14)", () => {
  it("lists the beads as an entry of the Link_Kind, and none for a Link without beads", () => {
    const beads = { spacing: 0.15, radius: 2 } as const;
    const part: ClientExtensionPart = {
      ...NETWORK_CLIENT_PART,
      appearances: {
        ...NETWORK_CLIENT_PART.appearances,
        link: (NETWORK_CLIENT_PART.appearances.link ?? []).map((a) =>
          a.id === NETWORK_APPEARANCE_IDS.networkCable ? { ...a, beads } : a,
        ),
      },
    };
    const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART, part]).registry;
    const entries = legendModel([...COMPUTE, NETWORK], registry, NONE);
    const entry = byId(entries, "link-beads:Network_Cable");
    expect(entry.group).toBe("link");
    expect(entry.sample).toEqual({ kind: "link-beads", beads });
    expect(entry.name).toBe("Network Cable: round beads along the line");

    const plain = legendModel([...COMPUTE, NETWORK], BOTH_REGISTRY, NONE);
    expect(ids(plain, "link").some((id) => id.startsWith("link-beads:"))).toBe(false);
  });
});

describe("legendModel palettes (Req 4.14, 12.2)", () => {
  const resolve = (id: string) => resolveColorBy(id, COMPUTE_REGISTRY, ["Compute"], []);

  it("lists the gauge and the palette of a quantity mode with the value of each step", () => {
    const colorBy = resolve("vm-size");
    expect(colorBy.kind).toBe("quantity");
    const entries = legendModel(COMPUTE, COMPUTE_REGISTRY, colorBy);

    expect(ids(entries, "gauge")).toEqual(["gauge:compute-vm-server:vcpuCount"]);
    expect(byId(entries, "gauge:compute-vm-server:vcpuCount").sample).toEqual({
      kind: "gauge",
      gauge: VCPU_GAUGE,
      steps: 8,
      outlinePixels: 2,
    });

    const palette = entries.filter((e) => e.group === "palette");
    const colours = stepPalette(9);
    expect(palette.map((e) => e.sample)).toEqual([
      ...colours.map((colour) => ({ kind: "palette-step", colour })),
      { kind: "palette-step", colour: HALL_COLOURS.unitFace },
    ]);
    expect(palette.map((e) => e.name)).toEqual([
      "VM size: below 1",
      "VM size: 1 to below 2",
      "VM size: 2 to below 4",
      "VM size: 4 to below 8",
      "VM size: 8 to below 16",
      "VM size: 16 to below 32",
      "VM size: 32 to below 64",
      "VM size: 64 to below 128",
      "VM size: 128 or more",
      "VM size: no value, or not coloured by this mode",
    ]);
  });

  it("names percentage steps", () => {
    const entries = legendModel(COMPUTE, COMPUTE_REGISTRY, resolve("host-cpu"));
    const names = entries.filter((e) => e.group === "palette").map((e) => e.name);
    expect(names[0]).toBe("Host CPU load: below 10%");
    expect(names[3]).toBe("Host CPU load: 30% to below 40%");
    expect(names[10]).toBe("Host CPU load: 100% or more");
    expect(ids(entries, "gauge")).toEqual(["gauge:compute-host-server:cpuUtilization"]);
  });

  it("names the Availability_Zones of the Rows in name order with their tints", () => {
    // The Zone_Label names each zone (hall-polish Requirement 41, criterion 7): a label that holds
    // the word "zone" stands alone.
    const rows = [
      { availabilityZone: "az-b", zoneLabel: "az-b" },
      { availabilityZone: null, zoneLabel: "No Availability Zone" },
      { availabilityZone: "az-a", zoneLabel: "az-a" },
      { availabilityZone: "2", zoneLabel: "westeurope zone 2" },
      { availabilityZone: "az-b", zoneLabel: "az-b" },
    ];
    const colorBy = resolve("availability-zone");
    const entries = legendModel(COMPUTE, COMPUTE_REGISTRY, colorBy, rows);
    const palette = entries.filter((e) => e.group === "palette");
    expect(palette.map((e) => [e.name, e.sample])).toEqual([
      ["westeurope zone 2", { kind: "palette-step", colour: AVAILABILITY_ZONE_TINTS[0] }],
      ["Availability zone az-a", { kind: "palette-step", colour: AVAILABILITY_ZONE_TINTS[1] }],
      ["Availability zone az-b", { kind: "palette-step", colour: AVAILABILITY_ZONE_TINTS[2] }],
      ["Row without an availability zone", { kind: "palette-step", colour: HALL_COLOURS.unitFace }],
    ]);
    expect(ids(entries, "gauge")).toEqual([]);

    // Without Rows, the twelve tints in their order.
    const tints = legendModel(COMPUTE, COMPUTE_REGISTRY, colorBy).filter(
      (e) => e.group === "palette",
    );
    expect(tints).toHaveLength(AVAILABILITY_ZONE_TINTS.length + 1);
  });
});

describe("legendModel blocks (hall-polish task 47.7; Req 12.2, 12.4)", () => {
  it("lists the group block after aisle", () => {
    const at = LEGEND_GROUPS.indexOf("aisle");
    expect(LEGEND_GROUPS[at + 1]).toBe("block");
  });

  it("lists one Block_Mark per block in hall order, after the aisles", () => {
    const rows = [
      { availabilityZone: "zone-b", zoneLabel: "zone-b" },
      { availabilityZone: null, zoneLabel: "No Availability Zone" },
      { availabilityZone: "zone-a", zoneLabel: "zone-a" },
      { availabilityZone: "2", zoneLabel: "westeurope zone 2" },
    ];
    const blocks: LegendBlock[] = [
      {
        id: "zone:zone-b" as BlockId,
        kind: "zone",
        availabilityZone: "zone-b",
        zoneLabel: "zone-b",
      },
      {
        id: "zone:zone-a" as BlockId,
        kind: "zone",
        availabilityZone: "zone-a",
        zoneLabel: "zone-a",
      },
      {
        id: "zone:2" as BlockId,
        kind: "zone",
        availabilityZone: "2",
        zoneLabel: "westeurope zone 2",
      },
      {
        id: "regional" as BlockId,
        kind: "regional",
        availabilityZone: null,
        zoneLabel: "No Availability Zone",
      },
    ];
    const entries = legendModel(COMPUTE, COMPUTE_REGISTRY, NONE, rows, blocks);
    expect(ids(entries, "block")).toEqual([
      "block:zone:zone-b",
      "block:zone:zone-a",
      "block:zone:2",
      "block:regional",
    ]);
    const all = ids(entries);
    expect(all.indexOf("block:zone:zone-b")).toBe(all.indexOf("aisle:hot") + 1);
    const first = byId(entries, "block:zone:zone-b");
    // A Zone_Label that holds the word "zone" stands alone, so no name reads "Zone zone-b" or
    // "Zone westeurope zone 2" (decisions item 105).
    expect(first.name).toMatch(/^zone-b: /);
    expect(byId(entries, "block:zone:2").name).toMatch(/^westeurope zone 2: /);
    expect(first.sample).toMatchObject({
      kind: "block-mark",
      outlineWidth: BLOCK_OUTLINE_WIDTH,
      floor: HALL_COLOURS.floorTile,
    });
    expect(byId(entries, "block:regional").name).toContain("neutral grey");
    // Without blocks, the group is empty.
    expect(ids(legendModel(COMPUTE, COMPUTE_REGISTRY, NONE, rows), "block")).toEqual([]);
  });
});
