// fast-check arbitraries for client parts and the field values that their gauges read
// (hall-polish tasks.md, tasks 4.6 and 4.7; design.md, Properties 8 and 9).
//
// `arbClientPart` draws either one of the real Compute, Network, and Generic client parts or a
// generated part: Equipment appearances with Quantity_Gauges of every `QuantityScale` kind,
// Component appearances with traffic marks, and Color_By_Modes whose identifiers include ones
// outside `COLOR_BY_MODES`, the core `none` and `availability-zone`, and duplicates. Field names,
// appearance identifiers, and Extension names come from small pools, so gauges, marks, and modes
// of different parts read the same fields and register the same identifiers often.
//
// `arbGaugeFieldValues` draws the field values of one item over the same field pool: each field
// absent, not a number (text, a boolean, a list, NaN, an infinity), 0, or a number that lands on
// and beside the step boundaries of the scales (powers of two and of ten, multiples of whole
// percentage points) as well as anywhere from 0 to 10^13.
import { COLOR_BY_MODES, type FieldValue, type FieldValues } from "@rackwalk/contract";
import fc from "fast-check";
import { COMPUTE_CLIENT_PART } from "../../../src/extensions/compute/appearances.js";
import { GENERIC_CLIENT_PART } from "../../../src/extensions/generic/appearances.js";
import { NETWORK_CLIENT_PART } from "../../../src/extensions/network/appearances.js";
import type {
  ClientExtensionPart,
  ColorByModeRegistration,
  ComponentAppearance,
  EquipmentAppearance,
  QuantityGauge,
  QuantityScale,
  RegisteredColorByModeId,
  TrafficMark,
} from "../../../src/render-model/appearances.js";

/** The real client parts, in the order the client registers them. */
export const REAL_CLIENT_PARTS: readonly ClientExtensionPart[] = [
  COMPUTE_CLIENT_PART,
  NETWORK_CLIENT_PART,
  GENERIC_CLIENT_PART,
];

/** The fields that generated gauges, marks, and modes read, including the real ones. */
export const GAUGE_FIELD_POOL: readonly string[] = [
  "vcpuCount",
  "memoryBytes",
  "cpuUtilization",
  "memoryUtilization",
  "trafficInBitsPerSecond",
  "trafficOutBitsPerSecond",
  "sampleCount",
  "sampleLoad",
];

/** The Equipment appearance identifiers of generated parts. */
export const GENERATED_EQUIPMENT_IDS: readonly string[] = [
  "gen-unit-a",
  "gen-unit-b",
  "gen-unit-c",
  "gen-unit-d",
];

/** The Component appearance identifiers of generated parts. */
export const GENERATED_COMPONENT_IDS: readonly string[] = [
  "gen-port-a",
  "gen-port-b",
  "gen-port-c",
];

/** Color_By_Mode identifiers outside `COLOR_BY_MODES`. */
export const UNKNOWN_COLOR_BY_MODE_IDS: readonly string[] = ["rainbow", "VM-Size", "", "vm_size"];

/** The Extension names of generated parts; the real names come up too, for duplicate parts. */
const GENERATED_EXTENSIONS = ["Gen-A", "Gen-B", "Gen-C"] as const;
const REAL_EXTENSIONS = REAL_CLIENT_PARTS.map((part) => part.extension);

export const arbPipsScale: fc.Arbitrary<QuantityScale> = fc.record({
  kind: fc.constant("pips-log2" as const),
  maxPips: fc.integer({ min: 1, max: 12 }),
});

export const arbLog2RangeScale: fc.Arbitrary<QuantityScale> = fc
  .record({
    minExp: fc.integer({ min: -2, max: 35 }),
    mantissa: fc.constantFrom(1, 1, 1.5, 3),
    spanExp: fc.integer({ min: 1, max: 14 }),
    steps: fc.integer({ min: 1, max: 16 }),
  })
  .map(({ minExp, mantissa, spanExp, steps }) => {
    const min = mantissa * 2 ** minExp;
    return { kind: "log2-range" as const, min, max: min * 2 ** spanExp, steps };
  });

export const arbPercentScale: fc.Arbitrary<QuantityScale> = fc.record({
  kind: fc.constant("percent" as const),
  stepPoints: fc.oneof(
    fc.constantFrom(1, 2, 5, 10, 20, 25, 50, 100),
    fc.integer({ min: 1, max: 100 }),
  ),
});

export const arbDecadeScale: fc.Arbitrary<QuantityScale> = fc
  .record({
    minExp: fc.integer({ min: 0, max: 9 }),
    spanExp: fc.integer({ min: 1, max: 10 }),
    marks: fc.integer({ min: 1, max: 6 }),
  })
  .map(({ minExp, spanExp, marks }) => ({
    kind: "decade" as const,
    min: Number(`1e${minExp}`),
    max: Number(`1e${minExp + spanExp}`),
    marks,
  }));

/** A scale of every `QuantityScale` kind. */
export const arbQuantityScale: fc.Arbitrary<QuantityScale> = fc.oneof(
  arbPipsScale,
  arbLog2RangeScale,
  arbPercentScale,
  arbDecadeScale,
);

const arbField = fc.constantFrom(...GAUGE_FIELD_POOL);

export const arbQuantityGauge: fc.Arbitrary<QuantityGauge> = fc
  .record({
    field: arbField,
    label: fc.constantFrom("A", "Load", "Size", "Memory use"),
    form: fc.constantFrom("bar" as const, "pips" as const),
    scale: arbQuantityScale,
    zeroIsNoValue: fc.option(fc.boolean(), { nil: undefined }),
    activity: fc.option(fc.boolean(), { nil: undefined }),
  })
  .map(({ zeroIsNoValue, activity, ...rest }) => ({
    ...rest,
    ...(zeroIsNoValue === undefined ? {} : { zeroIsNoValue }),
    ...(activity === undefined ? {} : { activity }),
  }));

export const arbTrafficMark: fc.Arbitrary<TrafficMark> = fc.record({
  inField: arbField,
  outField: arbField,
  scale: fc.oneof(
    { weight: 3, arbitrary: arbDecadeScale },
    { weight: 1, arbitrary: arbQuantityScale },
  ),
});

const arbEquipmentAppearance: fc.Arbitrary<EquipmentAppearance> = fc
  .record({
    id: fc.constantFrom(...GENERATED_EQUIPMENT_IDS),
    gauges: fc.option(fc.array(arbQuantityGauge, { maxLength: 5 }), { nil: undefined }),
  })
  .map(({ id, gauges }) => ({
    id,
    faceStyle: "server",
    statusLed: true as const,
    ...(gauges === undefined ? {} : { gauges }),
  }));

const arbComponentAppearance: fc.Arbitrary<ComponentAppearance> = fc
  .record({
    id: fc.constantFrom(...GENERATED_COMPONENT_IDS),
    trafficMark: fc.option(arbTrafficMark, { nil: undefined }),
  })
  .map(({ id, trafficMark }) => ({
    id,
    markerStyle: "rj45",
    ...(trafficMark === undefined ? {} : { trafficMark }),
  }));

/** A Color_By_Mode identifier: registrable, core, or outside `COLOR_BY_MODES`. */
export const arbColorByModeId: fc.Arbitrary<RegisteredColorByModeId> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...COLOR_BY_MODES) },
  { weight: 1, arbitrary: fc.constantFrom(...UNKNOWN_COLOR_BY_MODE_IDS) },
) as fc.Arbitrary<RegisteredColorByModeId>;

export const arbColorByModeRegistration: fc.Arbitrary<ColorByModeRegistration> = fc
  .record({
    id: arbColorByModeId,
    label: fc.constantFrom("Size", "Load", "Activity"),
    appearances: fc.uniqueArray(fc.constantFrom(...GENERATED_EQUIPMENT_IDS, "compute-vm-server"), {
      minLength: 1,
      maxLength: 3,
    }),
    field: arbField,
    scale: arbQuantityScale,
    requiresFeature: fc.option(fc.constantFrom("vm-activity", "other-feature"), { nil: undefined }),
  })
  .map(({ requiresFeature, ...rest }) => ({
    ...rest,
    ...(requiresFeature === undefined ? {} : { requiresFeature }),
  }));

/** A part's Color_By_Modes, sometimes with one of them listed twice. */
const arbColorByModes: fc.Arbitrary<readonly ColorByModeRegistration[]> = fc
  .tuple(fc.array(arbColorByModeRegistration, { maxLength: 4 }), fc.boolean())
  .map(([modes, repeat]) => {
    const first = modes[0];
    return repeat && first !== undefined ? [...modes, first] : modes;
  });

/** A generated client part with gauges, traffic marks, and Color_By_Modes. */
export const arbGeneratedClientPart: fc.Arbitrary<ClientExtensionPart> = fc
  .record({
    extension: fc.oneof(
      { weight: 5, arbitrary: fc.constantFrom(...GENERATED_EXTENSIONS) },
      { weight: 1, arbitrary: fc.constantFrom(...REAL_EXTENSIONS) },
    ),
    equipment: fc.array(arbEquipmentAppearance, { maxLength: 3 }),
    component: fc.array(arbComponentAppearance, { maxLength: 2 }),
    colorByModes: fc.option(arbColorByModes, { nil: undefined }),
  })
  .map(({ extension, equipment, component, colorByModes }) => ({
    extension,
    appearances: { equipment, component },
    ...(colorByModes === undefined ? {} : { colorByModes }),
  }));

/** One client part: a real one or a generated one. */
export const arbClientPart: fc.Arbitrary<ClientExtensionPart> = fc.oneof(
  { weight: 1, arbitrary: fc.constantFrom(...REAL_CLIENT_PARTS) },
  { weight: 2, arbitrary: arbGeneratedClientPart },
);

/** The client parts registered in one client, in registration order. */
export const arbClientParts: fc.Arbitrary<readonly ClientExtensionPart[]> = fc.array(
  arbClientPart,
  {
    maxLength: 5,
  },
);

/** A field value that is not a finite number. */
export const arbNonNumericValue: fc.Arbitrary<FieldValue> = fc.oneof(
  fc.constantFrom("8", "", "fast", "NaN"),
  fc.boolean(),
  fc.array(fc.integer({ min: 0, max: 64 }), { maxLength: 2 }),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
);

/** A factor that puts a value on a boundary or just beside it. */
const arbNudge = fc.constantFrom(1, 1, 1 - 1e-6, 1 + 1e-6);

/** A number from 0 up that lands on and beside the step boundaries of the scales. */
export const arbQuantityNumber: fc.Arbitrary<number> = fc.oneof(
  fc.tuple(fc.integer({ min: -3, max: 46 }), arbNudge).map(([e, f]) => 2 ** e * f),
  fc.tuple(fc.integer({ min: 0, max: 13 }), arbNudge).map(([e, f]) => Number(`1e${e}`) * f),
  fc.integer({ min: 1, max: 200 }),
  fc.integer({ min: 0, max: 300 }).map((n) => n / 2),
  fc.double({ min: 0, max: 1e13, noNaN: true }),
);

/** The value of one field: absent (`undefined`), not a number, 0, or a number. */
export const arbGaugeFieldValue: fc.Arbitrary<FieldValue | undefined> = fc.oneof(
  { weight: 1, arbitrary: fc.constant(undefined) },
  { weight: 1, arbitrary: arbNonNumericValue },
  { weight: 1, arbitrary: fc.constant(0) },
  { weight: 4, arbitrary: arbQuantityNumber },
);

/** The field values of one item over `GAUGE_FIELD_POOL`; an absent field has no key. */
export const arbGaugeFieldValues: fc.Arbitrary<FieldValues> = fc
  .tuple(...GAUGE_FIELD_POOL.map(() => arbGaugeFieldValue))
  .map((values) => {
    const fields: FieldValues = {};
    GAUGE_FIELD_POOL.forEach((field, i) => {
      const value = values[i];
      if (value !== undefined) fields[field] = value;
    });
    return fields;
  });
