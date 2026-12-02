import type { KindName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { HALL_COLOURS } from "../overlays/palette.js";
import {
  buildAppearanceRegistry,
  type ClientExtensionPart,
  type ColorByModeRegistration,
  EMPTY_APPEARANCE_REGISTRY,
  PLAIN_OVERVIEW_LOOK,
  PLAIN_RACK_LOOK,
  registerClientPart,
  resolveAppearance,
  resolveRackLook,
} from "./appearances.js";

const kind = (name: string): KindName => name as KindName;

const SAMPLE_PART: ClientExtensionPart = {
  extension: "Sample",
  appearances: {
    equipment: [{ id: "sample-switch", faceStyle: "switch", statusLed: true }],
    component: [{ id: "sample-port", markerStyle: "rj45" }],
    link: [{ id: "sample-cable", lineStyle: "patch-cable" }],
    overview: [{ id: "sample-switch-rack", outline: "dashed", pattern: "diagonal-hatch" }],
  },
};

describe("resolveAppearance", () => {
  const { registry, conflicts } = buildAppearanceRegistry([SAMPLE_PART]);

  it("registers a part without conflicts", () => {
    expect(conflicts).toEqual([]);
    expect(registry.extensions).toEqual(["Sample"]);
    expect(registry.registeredBy("link", "sample-cable")).toBe("Sample");
  });

  it("gives each kind the appearance that the registry provides (Req 1.10, 3.10, 10.2, 10.9)", () => {
    expect(
      resolveAppearance(
        {
          category: "equipment",
          kind: { name: kind("Switch_Unit"), appearanceId: "sample-switch" },
        },
        registry,
      ),
    ).toEqual({
      category: "equipment",
      kindName: "Switch_Unit",
      source: "appearance",
      appearance: SAMPLE_PART.appearances.equipment?.[0],
    });
    expect(
      resolveAppearance(
        { category: "component", kind: { name: kind("Port"), appearanceId: "sample-port" } },
        registry,
      ),
    ).toMatchObject({ source: "appearance", appearance: { markerStyle: "rj45" } });
    expect(
      resolveAppearance(
        { category: "link", kind: { name: kind("Cable"), appearanceId: "sample-cable" } },
        registry,
      ),
    ).toMatchObject({ source: "appearance", appearance: { lineStyle: "patch-cable" } });
    expect(
      resolveAppearance(
        {
          category: "overview",
          kind: { name: kind("Switch_Rack"), overviewAppearanceId: "sample-switch-rack" },
        },
        registry,
      ),
    ).toMatchObject({ source: "appearance", appearance: { outline: "dashed" } });
  });

  it("falls back to the plain forms labelled with the kind name (Req 1.11, 3.19, 10.3, 10.10)", () => {
    expect(
      resolveAppearance(
        { category: "equipment", kind: { name: kind("Mystery_Unit"), appearanceId: "unknown" } },
        registry,
      ),
    ).toEqual({
      category: "equipment",
      kindName: "Mystery_Unit",
      source: "plain",
      plain: {
        shape: "plain-unit",
        statusLed: true,
        label: { text: "Mystery_Unit", faces: ["front", "rear"] },
      },
    });
    expect(
      resolveAppearance(
        { category: "component", kind: { name: kind("Gadget"), appearanceId: "unknown" } },
        registry,
      ),
    ).toMatchObject({ source: "plain", plain: { shape: "plain-marker", label: "Gadget" } });
    expect(
      resolveAppearance(
        { category: "link", kind: { name: kind("Wire"), appearanceId: "unknown" } },
        registry,
      ),
    ).toMatchObject({ source: "plain", plain: { shape: "plain-line", tooltipLabel: "Wire" } });
    expect(
      resolveAppearance(
        { category: "overview", kind: { name: kind("Odd_Rack"), overviewAppearanceId: "unknown" } },
        registry,
      ),
    ).toMatchObject({
      source: "plain",
      plain: { shape: "labelled-cell", label: "Odd_Rack", ...PLAIN_OVERVIEW_LOOK },
    });
  });

  it("looks an identifier up only in the table of the kind's category", () => {
    // `sample-port` is a Component appearance, so an Equipment_Kind naming it is drawn plain.
    expect(
      resolveAppearance(
        { category: "equipment", kind: { name: kind("Odd_Unit"), appearanceId: "sample-port" } },
        registry,
      ).source,
    ).toBe("plain");
  });

  it("resolves every kind as plain against the empty registry", () => {
    expect(
      resolveAppearance(
        { category: "link", kind: { name: kind("Cable"), appearanceId: "sample-cable" } },
        EMPTY_APPEARANCE_REGISTRY,
      ).source,
    ).toBe("plain");
  });
});

describe("registerClientPart", () => {
  it("leaves the given registry unchanged", () => {
    const { registry } = registerClientPart(EMPTY_APPEARANCE_REGISTRY, SAMPLE_PART);
    expect(registry.equipment("sample-switch")).toBeDefined();
    expect(EMPTY_APPEARANCE_REGISTRY.equipment("sample-switch")).toBeUndefined();
    expect(EMPTY_APPEARANCE_REGISTRY.extensions).toEqual([]);
  });

  it("keeps the first registration of an identifier and reports each later one in order", () => {
    const other: ClientExtensionPart = {
      extension: "Other",
      appearances: {
        equipment: [
          { id: "other-unit", faceStyle: "plain-box", statusLed: true },
          { id: "sample-switch", faceStyle: "imposter", statusLed: true },
          { id: "other-unit", faceStyle: "second", statusLed: true },
        ],
        link: [{ id: "sample-cable", lineStyle: "imposter" }],
      },
    };
    const { registry, conflicts } = buildAppearanceRegistry([SAMPLE_PART, other]);

    expect(conflicts).toEqual([
      {
        type: "duplicate-id",
        category: "equipment",
        id: "sample-switch",
        extension: "Other",
        registeredBy: "Sample",
      },
      {
        type: "duplicate-id",
        category: "equipment",
        id: "other-unit",
        extension: "Other",
        registeredBy: "Other",
      },
      {
        type: "duplicate-id",
        category: "link",
        id: "sample-cable",
        extension: "Other",
        registeredBy: "Sample",
      },
    ]);
    expect(registry.equipment("sample-switch")?.faceStyle).toBe("switch");
    expect(registry.equipment("other-unit")?.faceStyle).toBe("plain-box");
    expect(registry.link("sample-cable")?.lineStyle).toBe("patch-cable");
    expect(registry.extensions).toEqual(["Sample", "Other"]);
  });

  it("allows one identifier in different categories", () => {
    const { conflicts } = buildAppearanceRegistry([
      {
        extension: "Shared",
        appearances: {
          equipment: [{ id: "shared", faceStyle: "box", statusLed: true }],
          component: [{ id: "shared", markerStyle: "dot" }],
        },
      },
    ]);
    expect(conflicts).toEqual([]);
  });

  it("leaves out a second part of the same Extension whole", () => {
    const again: ClientExtensionPart = {
      extension: "Sample",
      appearances: { component: [{ id: "sample-led", markerStyle: "led" }] },
    };
    const { registry, conflicts } = buildAppearanceRegistry([SAMPLE_PART, again]);
    expect(conflicts).toEqual([{ type: "duplicate-part", extension: "Sample" }]);
    expect(registry.component("sample-led")).toBeUndefined();
    expect(registry.extensions).toEqual(["Sample"]);
  });

  it("leaves out an Overview_Map appearance that looks like another Rack_Kind's (Req 3.10)", () => {
    const { registry, conflicts } = buildAppearanceRegistry([
      SAMPLE_PART,
      {
        extension: "Lookalike",
        appearances: {
          overview: [
            { id: "copy", outline: "dashed", pattern: "diagonal-hatch" },
            { id: "plain-copy", ...PLAIN_OVERVIEW_LOOK },
            { id: "distinct", outline: "dashed", pattern: "dots" },
          ],
        },
      },
    ]);
    expect(conflicts).toEqual([
      {
        type: "same-overview-look",
        id: "copy",
        extension: "Lookalike",
        sameAs: { id: "sample-switch-rack", registeredBy: "Sample" },
      },
      { type: "same-overview-look", id: "plain-copy", extension: "Lookalike" },
    ]);
    expect(registry.overview("copy")).toBeUndefined();
    expect(registry.overview("plain-copy")).toBeUndefined();
    expect(registry.overview("distinct")).toBeDefined();
  });

  it("keeps a state cue and a down-dash whose symbols are cue symbols (Req 10.4, 10.5, 10.7)", () => {
    const cue = { field: "linkState", symbols: { Up: "chevron-up", Down: "chevron-down" } };
    const downField = { field: "linkState", value: "Down" };
    const { registry, conflicts } = buildAppearanceRegistry([
      {
        extension: "Cued",
        appearances: {
          component: [{ id: "cued-port", markerStyle: "rj45", stateCue: cue }],
          link: [{ id: "cued-cable", lineStyle: "patch-cable", downField }],
        },
      },
    ]);
    expect(conflicts).toEqual([]);
    expect(registry.component("cued-port")?.stateCue).toEqual(cue);
    expect(registry.link("cued-cable")?.downField).toEqual(downField);
  });

  it("leaves out a Component appearance whose state cue names an unknown symbol", () => {
    const { registry, conflicts } = buildAppearanceRegistry([
      {
        extension: "Miscued",
        appearances: {
          component: [
            {
              id: "miscued-port",
              markerStyle: "rj45",
              stateCue: {
                field: "linkState",
                symbols: { Up: "chevron-up", Down: "circle", Unknown: "sparkle" },
              },
            },
            { id: "plain-port", markerStyle: "rj45" },
          ],
        },
      },
    ]);
    expect(conflicts).toEqual([
      {
        type: "unknown-cue-symbol",
        id: "miscued-port",
        extension: "Miscued",
        field: "linkState",
        value: "Down",
        symbol: "circle",
      },
      {
        type: "unknown-cue-symbol",
        id: "miscued-port",
        extension: "Miscued",
        field: "linkState",
        value: "Unknown",
        symbol: "sparkle",
      },
    ]);
    expect(registry.component("miscued-port")).toBeUndefined();
    expect(registry.component("plain-port")).toBeDefined();
    expect(
      resolveAppearance(
        { category: "component", kind: { name: kind("Port"), appearanceId: "miscued-port" } },
        registry,
      ).source,
    ).toBe("plain");
  });

  it("rejects a registry that this module did not build", () => {
    const foreign = { ...EMPTY_APPEARANCE_REGISTRY };
    expect(() => registerClientPart(foreign, SAMPLE_PART)).toThrow(/registry built by this module/);
  });
});

describe("resolveRackLook (hall-polish Req 1.2, 2.9, 2.10)", () => {
  const { registry, conflicts } = buildAppearanceRegistry([
    {
      extension: "Tinted",
      appearances: {
        overview: [
          {
            id: "tinted-rack",
            outline: "double",
            pattern: "none",
            rackLook: { frameTint: "#3b313f" },
          },
          { id: "untinted-rack", outline: "thick", pattern: "cross-hatch" },
        ],
      },
    },
  ]);

  it("registers Rack_Looks without conflicts", () => {
    expect(conflicts).toEqual([]);
  });

  it("gives the registered frame tint and the Overview_Map cell's outline and pattern", () => {
    expect(
      resolveRackLook(registry, { name: kind("Tinted_Rack"), overviewAppearanceId: "tinted-rack" }),
    ).toEqual({
      kindName: "Tinted_Rack",
      source: "appearance",
      frameTint: "#3b313f",
      band: { outline: "double", pattern: "none" },
    });
  });

  it("gives the plain Rack_Look where no appearance is registered", () => {
    expect(PLAIN_RACK_LOOK).toEqual({
      frameTint: HALL_COLOURS.rackFrame,
      band: PLAIN_OVERVIEW_LOOK,
    });
    expect(
      resolveRackLook(EMPTY_APPEARANCE_REGISTRY, {
        name: kind("Other_Rack"),
        overviewAppearanceId: "tinted-rack",
      }),
    ).toEqual({ kindName: "Other_Rack", source: "plain", ...PLAIN_RACK_LOOK });
  });

  it("keeps the cell's band with the plain tint where the appearance has no rackLook", () => {
    expect(
      resolveRackLook(registry, { name: kind("Bare_Rack"), overviewAppearanceId: "untinted-rack" }),
    ).toEqual({
      kindName: "Bare_Rack",
      source: "plain",
      frameTint: HALL_COLOURS.rackFrame,
      band: { outline: "thick", pattern: "cross-hatch" },
    });
  });
});

describe("Quantity_Gauges, traffic marks, and Color_By_Modes (hall-polish Req 4.1, 4.2, 26.17)", () => {
  const percent = { kind: "percent", stepPoints: 10 } as const;
  const vmSize: ColorByModeRegistration = {
    id: "vm-size",
    label: "VM size",
    appearances: ["sample-vm"],
    field: "vcpuCount",
    scale: { kind: "pips-log2", maxPips: 8 },
  };
  const hostCpu: ColorByModeRegistration = {
    id: "host-cpu",
    label: "Host CPU load",
    appearances: ["sample-host"],
    field: "cpuUtilization",
    scale: percent,
  };
  const GAUGED: ClientExtensionPart = {
    extension: "Gauged",
    appearances: {
      equipment: [
        {
          id: "sample-vm",
          faceStyle: "server",
          statusLed: true,
          gauges: [
            {
              field: "vcpuCount",
              label: "vCPU",
              form: "pips",
              scale: vmSize.scale,
              zeroIsNoValue: true,
            },
            { field: "cpuUtilization", label: "CPU", form: "bar", scale: percent, activity: true },
          ],
        },
      ],
      component: [
        {
          id: "sample-nic",
          markerStyle: "rj45",
          trafficMark: {
            inField: "trafficInBitsPerSecond",
            outField: "trafficOutBitsPerSecond",
            scale: { kind: "decade", min: 1e3, max: 1e9, marks: 3 },
          },
        },
      ],
    },
    colorByModes: [vmSize, hostCpu],
  };
  // An identifier the type forbids, as a client part built outside the type checker could give it.
  const withId = (id: string): ColorByModeRegistration =>
    ({ ...hostCpu, id }) as unknown as ColorByModeRegistration;

  it("keeps the gauges and traffic mark on the registered appearances", () => {
    const { registry, conflicts } = buildAppearanceRegistry([GAUGED]);
    expect(conflicts).toEqual([]);
    expect(registry.equipment("sample-vm")?.gauges?.map((g) => g.field)).toEqual([
      "vcpuCount",
      "cpuUtilization",
    ]);
    expect(registry.component("sample-nic")?.trafficMark?.inField).toBe("trafficInBitsPerSecond");
  });

  it("lists the registered modes in part and entry order with their Extension", () => {
    const later: ClientExtensionPart = {
      extension: "Later",
      appearances: {},
      colorByModes: [{ ...hostCpu, id: "vm-cpu-activity", requiresFeature: "vm-activity" }],
    };
    const { registry } = buildAppearanceRegistry([GAUGED, later]);
    expect(registry.colorByModes().map(({ mode, extension }) => [mode.id, extension])).toEqual([
      ["vm-size", "Gauged"],
      ["host-cpu", "Gauged"],
      ["vm-cpu-activity", "Later"],
    ]);
    expect(EMPTY_APPEARANCE_REGISTRY.colorByModes()).toEqual([]);
  });

  it("leaves out a mode outside COLOR_BY_MODES or provided by the core, keeping the rest", () => {
    const part: ClientExtensionPart = {
      ...GAUGED,
      colorByModes: [withId("rainbow"), withId("none"), vmSize, withId("availability-zone")],
    };
    const { registry, conflicts } = buildAppearanceRegistry([part]);
    expect(conflicts).toEqual([
      { type: "unknown-color-by-mode", id: "rainbow", extension: "Gauged" },
      { type: "unknown-color-by-mode", id: "none", extension: "Gauged" },
      { type: "unknown-color-by-mode", id: "availability-zone", extension: "Gauged" },
    ]);
    expect(registry.colorByModes().map(({ mode }) => mode.id)).toEqual(["vm-size"]);
    expect(registry.equipment("sample-vm")).toBeDefined();
    expect(registry.component("sample-nic")).toBeDefined();
  });

  it("keeps the first registration of a mode and reports each later one", () => {
    const rival: ClientExtensionPart = {
      extension: "Rival",
      appearances: { equipment: [{ id: "rival-unit", faceStyle: "server", statusLed: true }] },
      colorByModes: [{ ...vmSize, label: "Rival size" }],
    };
    const { registry, conflicts } = buildAppearanceRegistry([GAUGED, rival]);
    expect(conflicts).toEqual([
      {
        type: "duplicate-color-by-mode",
        id: "vm-size",
        extension: "Rival",
        registeredBy: "Gauged",
      },
    ]);
    const sizes = registry.colorByModes().filter(({ mode }) => mode.id === "vm-size");
    expect(sizes).toEqual([{ mode: vmSize, extension: "Gauged" }]);
    expect(registry.equipment("rival-unit")).toBeDefined();
  });
});
