// fast-check arbitraries for Layout_Definition and Topology_Definition files (administration
// tasks.md, task 2.4; design.md, "Testing Strategy", Properties 1 and 3; Req 3.10, 3.21, 5.17).
//
// - `arbDefinitionFileDeclarations` gives a set of enabled Extension_Declarations with the registry
//   built from them: always the Compute_Extension and the fixture Extension of
//   `../fixture-extension.ts`, so that every shape of Equipment_Kind, Rack_Kind, and
//   Topology_Definition entry kind is declared, and, three times in four, the declarations of a
//   valid generated set of `declarations.ts` beside them, with that set's configured Rack_Slot
//   counts and settings. The generated declarations lose their fallback kind, because the fixture
//   Extension declares one and at most one may be enabled (Req 9.30).
// - `arbLayoutDefinitionFile` gives a valid Layout_Definition file over such a set: the parsed
//   `LayoutDefinition` that the file holds and the file text. The file passes the Layout_Parser
//   (Req 3.2, 3.3, 3.18, 3.22) and the file checks of Req 3.4 to 3.8, 3.23, and 3.24: Row positions
//   are unique, Racks stand in listed Rows at unique positions up to Racks_Per_Row, each entry lies
//   in a listed Rack whose Rack_Kind lists the entry's Equipment_Kind, within the Rack_Slots in
//   effect, without overlapping another entry, and each entity has one entry. The numbers in effect
//   are the file's options over the registry's values (`resolveLayoutOptions`), and every option
//   that the file sets leaves room for the tallest Equipment_Kind of its Rack_Kind. Rows without
//   Racks, Racks without entries, absent options, and options with absent values all occur.
// - `arbTopologyDefinitionFile` gives a valid Topology_Definition file over such a set: the parsed
//   `TopologyDefinitionFile` and the file text. Three times in four every kind that the enabled
//   declarations list as a Topology_Definition entry appears at least once. The file passes the
//   Topology_Parser (Req 5.3 to 5.6, 5.8) and the checks of Req 5.7 and 5.9 with an empty reported
//   Inventory: every provider identifier is unique in the file, each Component belongs to an entity
//   of the file whose Equipment_Kind the Component_Kind lists, each Link connects two different
//   Components of the file of the kinds it lists, and each membership names a member and a
//   Group_Entity of the file. An entry whose reference has no candidate in the file is left out.
//
// The file text is the JSON of the parsed value, indented in one of several ways, with `\n` or
// `\r\n` line breaks, at times a leading byte order mark, and `//` and `/* */` comments before,
// inside, and after lines. The strings are unusual but valid: comment markers, quotes, and
// backslashes inside strings, white space around text, control characters, non-ASCII and
// right-to-left text, and names such as `__proto__`. Numbers are finite and never -0, which JSON
// writes as 0, so the parsed value equals the generated one.
import {
  COMPUTE_KINDS,
  CORE_SETTING_RANGES,
  type ConnectionId,
  type DeclaredLayoutKinds,
  type ExtensionDeclaration,
  type ExtensionModule,
  type FeatureId,
  type FieldScalar,
  type FieldValue,
  type FieldValues,
  type FieldValueType,
  type KindName,
  type LayoutDefinition,
  type LayoutDefinitionEntry,
  type LayoutDefinitionRack,
  type LayoutDefinitionRow,
  type LayoutOptions,
  type ProviderId,
  RACK_SLOT_COUNT_RANGE,
  type TopologyComponentEntry,
  type TopologyDefinitionFile,
  type TopologyEntityEntry,
  type TopologyLinkEntry,
  type TopologyMembershipEntry,
} from "@rackwalk/contract";
import fc from "fast-check";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../../../src/extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type RegistryExtensionConfig,
  type ResolvedRackKind,
} from "../../../src/extensions/registry.js";
import { resolveLayoutOptions, slotCountIn } from "../../../src/layout/options.js";
import { FIXTURE_EXTENSION_NAME, fixtureExtension } from "../fixture-extension.js";
import { arbValidDeclarationSet, type DeclarationSetCase } from "./declarations.js";

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** A set of enabled Extension_Declarations and the registry built from them. */
export interface DefinitionFileDeclarations {
  /** The enabled declarations in registry order: the Compute_Extension, the fixture, the others. */
  readonly declarations: readonly ExtensionDeclaration[];
  readonly registry: ExtensionRegistry;
}

/** A valid Layout_Definition file and what it was generated over. */
export interface LayoutDefinitionFileCase extends DefinitionFileDeclarations {
  /** The Equipment_Kinds and Rack_Kinds of the enabled declarations, for the Layout_Parser. */
  readonly declaredKinds: DeclaredLayoutKinds;
  /** The layout options in effect without a Layout_Definition (the registry's values). */
  readonly baseOptions: LayoutOptions;
  /** The layout options in effect with this Layout_Definition. */
  readonly effectiveOptions: LayoutOptions;
  /** The `LayoutDefinition` that the file holds, as the Layout_Parser gives it. */
  readonly definition: LayoutDefinition;
  /** The file text, with comments. */
  readonly text: string;
}

/** A valid Topology_Definition file and what it was generated over. */
export interface TopologyDefinitionFileCase extends DefinitionFileDeclarations {
  /** The `TopologyDefinitionFile` that the file holds, as the Topology_Parser gives it. */
  readonly file: TopologyDefinitionFile;
  /** The file text, with comments. */
  readonly text: string;
}

// ---------------------------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------------------------

/** The code of a simulation definition that generates nothing, for generated declarations. */
const NO_SIMULATION = { generate: () => ({}), operationChanges: [] };

/**
 * The declaration without its fallback kind and with each of its kinds that no feature holds
 * assigned to one more feature, so that a Cloud_Adapter can report items of the kind (Req 9.9).
 */
function forFixtureSet(declaration: ExtensionDeclaration): ExtensionDeclaration {
  const { fallbackKind: _left, ...rest } = declaration;
  const assigned = new Set<KindName>(rest.capabilityFeatures.flatMap(({ kinds }) => kinds));
  for (const association of rest.associationKinds) {
    if (association.feature !== undefined) {
      assigned.add(association.name);
    }
  }
  const unassigned = [
    ...rest.entityKinds,
    ...rest.componentKinds,
    ...rest.linkKinds,
    ...rest.associationKinds,
  ]
    .map(({ name }) => name)
    .filter((name) => !assigned.has(name));
  if (unassigned.length === 0) {
    return rest;
  }
  const feature = {
    id: `${rest.name.toLowerCase()}-definition-files` as FeatureId,
    kinds: unassigned,
    operations: [],
  };
  return { ...rest, capabilityFeatures: [...rest.capabilityFeatures, feature] };
}

/** The Compute_Extension, the fixture Extension, and the generated declarations of `generated`. */
function buildDeclarations(generated: DeclarationSetCase | undefined): DefinitionFileDeclarations {
  const others = (generated?.declarations ?? [])
    .filter(({ name }) => name !== COMPUTE_EXTENSION_NAME)
    .map(forFixtureSet);
  const modules: ExtensionModule[] = [
    computeExtension,
    fixtureExtension,
    ...others.map(
      (declaration): ExtensionModule => ({
        declaration,
        conditions: {},
        ...(declaration.simulation !== undefined ? { simulation: NO_SIMULATION } : {}),
        providerSupports: {},
      }),
    ),
  ];
  const extensions: Record<string, RegistryExtensionConfig> = {
    [FIXTURE_EXTENSION_NAME]: { enabled: true },
  };
  for (const declaration of others) {
    extensions[declaration.name] = {
      enabled: true,
      settings: generated?.extensionSettings[declaration.name] ?? {},
    };
  }
  const result = buildExtensionRegistry(
    {
      extensions,
      ...(generated === undefined
        ? {}
        : {
            hostSlotsPerRack: generated.hostSlotsPerRack,
            vmSlotsPerRack: generated.vmSlotsPerRack,
            rackKindSlots: generated.rackKindSlots,
          }),
    },
    modules,
  );
  if (!result.ok) {
    throw new Error(
      `The declarations of a definition file: ${result.faults.map((fault) => fault.message).join("; ")}`,
    );
  }
  return {
    declarations: result.registry.declarations.map(({ declaration }) => declaration),
    registry: result.registry,
  };
}

const FIXTURE_ONLY = buildDeclarations(undefined);

/** Enabled declarations that hold the Compute_Extension and the fixture Extension. */
export const arbDefinitionFileDeclarations: fc.Arbitrary<DefinitionFileDeclarations> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_ONLY), weight: 1 },
  { arbitrary: arbValidDeclarationSet.map(buildDeclarations), weight: 3 },
);

/** The Equipment_Kinds and Rack_Kinds of a registry, as the Layout_Parser takes them. */
export function declaredLayoutKindsOf(registry: ExtensionRegistry): DeclaredLayoutKinds {
  return {
    equipmentKinds: registry.declarations.flatMap(({ equipmentKinds }) =>
      equipmentKinds.map(({ name }) => name),
    ),
    rackKinds: registry.declarations.flatMap(({ rackKinds }) => rackKinds.map(({ name }) => name)),
  };
}

// ---------------------------------------------------------------------------------------------
// Unusual but valid strings and numbers
// ---------------------------------------------------------------------------------------------

const UNUSUAL_TEXTS = [
  "// not a comment",
  "/* not a comment */",
  "*/ a stray close",
  'a "quoted" name',
  "back\\slash\\",
  "  padded  ",
  "tab\tand\nline break",
  "ünïcödé",
  "数据大厅",
  "🙂 rack 🧯",
  "\u202Eright-to-left",
  "nul\u0000char",
  "\u2028separator",
  "\ufeffbom",
  "__proto__",
  "constructor",
  "toString",
  "none",
  '{"rows":[]}',
  "x",
] as const;

const NON_BLANK = /\S/;

/** A string with at least one character other than white space. */
const arbNonBlankText: fc.Arbitrary<string> = fc
  .oneof(
    { arbitrary: fc.constantFrom(...UNUSUAL_TEXTS), weight: 1 },
    { arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 12 }), weight: 3 },
  )
  .filter((text) => NON_BLANK.test(text));

/** Any string, the empty string and white space included. */
const arbAnyText: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: fc.constantFrom("", " ", "\t"), weight: 1 },
  { arbitrary: arbNonBlankText, weight: 4 },
);

/** A finite number, never -0. */
const arbNumber: fc.Arbitrary<number> = fc
  .oneof(
    fc.integer({ min: -1_000_000, max: 1_000_000 }),
    fc.double({ noNaN: true, noDefaultInfinity: true }),
    fc.constantFrom(0, 1, -1, 0.1, 1e21, 5e-324, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE),
  )
  .map((value) => (Object.is(value, -0) ? 0 : value));

function arbScalar(type: "string" | "number" | "boolean"): fc.Arbitrary<FieldScalar> {
  switch (type) {
    case "string":
      return arbAnyText;
    case "number":
      return arbNumber;
    case "boolean":
      return fc.boolean();
  }
}

/** A value of a declared field of the given value type. */
function arbFieldValue(type: FieldValueType): fc.Arbitrary<FieldValue> {
  switch (type) {
    case "string":
    case "number":
    case "boolean":
      return arbScalar(type);
    case "string-list":
    case "number-list":
    case "boolean-list": {
      const scalar = type.slice(0, -"-list".length) as "string" | "number" | "boolean";
      return fc.array(arbScalar(scalar), { maxLength: 3 });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// File text with comments
// ---------------------------------------------------------------------------------------------

type CommentStyle = "line-before" | "block-before" | "line-after" | "block-after";

interface CommentPlan {
  readonly at: number;
  readonly style: CommentStyle;
  readonly text: string;
}

interface TextPlan {
  readonly indent: number | string;
  readonly newline: "\n" | "\r\n";
  readonly bom: boolean;
  readonly comments: readonly CommentPlan[];
}

const COMMENT_TEXTS = [
  "",
  '"not a string"',
  "// nested",
  "/* an opening marker",
  '{ "rows": [] }',
  "a trailing , comma",
  "ünïcödé 🙂",
  "*",
  "\\",
] as const;

const arbCommentText: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...COMMENT_TEXTS),
  fc.string({ unit: "grapheme", maxLength: 20 }),
);

const arbTextPlan: fc.Arbitrary<TextPlan> = fc.record({
  indent: fc.constantFrom<number | string>(0, 1, 2, 4, "\t"),
  newline: fc.constantFrom<"\n" | "\r\n">("\n", "\r\n"),
  bom: fc.boolean(),
  comments: fc.array(
    fc.record({
      at: fc.nat(),
      style: fc.constantFrom<CommentStyle>(
        "line-before",
        "block-before",
        "line-after",
        "block-after",
      ),
      text: arbCommentText,
    }),
    { maxLength: 8 },
  ),
});

function lineComment(text: string): string {
  return `// ${text.replace(/[\r\n]/g, " ")}`;
}

function blockComment(text: string): string {
  return `/* ${text.replaceAll("*/", "* /")} */`;
}

/**
 * The JSON text of a value with the comments of the plan. JSON.stringify escapes every line break
 * inside a string, so each comment sits between tokens or at the end of a line.
 */
function renderJson(value: unknown, plan: TextPlan): string {
  const lines = JSON.stringify(value, null, plan.indent).split("\n");
  const before = lines.map((): string[] => []);
  const prefix = lines.map(() => "");
  const suffix = lines.map(() => "");
  for (const comment of plan.comments) {
    const at = comment.at % lines.length;
    switch (comment.style) {
      case "line-before":
        before[at]?.push(lineComment(comment.text));
        break;
      case "block-before":
        prefix[at] = `${prefix[at] ?? ""}${blockComment(comment.text)} `;
        break;
      case "line-after":
        suffix[at] = `${suffix[at] ?? ""} ${lineComment(comment.text)}`;
        break;
      case "block-after":
        suffix[at] = `${suffix[at] ?? ""} ${blockComment(comment.text)}`;
        break;
    }
  }
  const out: string[] = [];
  lines.forEach((line, at) => {
    out.push(...(before[at] ?? []));
    out.push(`${prefix[at] ?? ""}${line}${suffix[at] ?? ""}`);
  });
  return `${plan.bom ? "\ufeff" : ""}${out.join(plan.newline)}${plan.newline}`;
}

/** Sorts by `sortKey`, keeping the generated order among equal keys. */
function bySortKey<T>(items: readonly { readonly sortKey: number; readonly item: T }[]): T[] {
  return [...items].sort((a, b) => a.sortKey - b.sortKey).map(({ item }) => item);
}

// ---------------------------------------------------------------------------------------------
// Layout_Definition files
// ---------------------------------------------------------------------------------------------

interface EntryPlan {
  readonly kindPick: number;
  /** Free Rack_Slots before the entry. */
  readonly gap: number;
  readonly sortKey: number;
}

interface RackPlan {
  /** Free Rack positions before the Rack. */
  readonly gap: number;
  readonly kindPick: number;
  readonly sortKey: number;
  readonly entries: readonly EntryPlan[];
}

interface RowPlan {
  /** Free Row positions before the Row. */
  readonly gap: number;
  readonly availabilityZone: string | null;
  readonly sortKey: number;
  readonly racks: readonly RackPlan[];
}

const arbEntryPlan: fc.Arbitrary<EntryPlan> = fc.record({
  kindPick: fc.nat(),
  gap: fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, { arbitrary: fc.nat(3), weight: 1 }),
  sortKey: fc.nat(),
});

const arbRackPlan: fc.Arbitrary<RackPlan> = fc.record({
  gap: fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, { arbitrary: fc.nat(3), weight: 1 }),
  kindPick: fc.nat(),
  sortKey: fc.nat(),
  entries: fc.array(arbEntryPlan, { maxLength: 6 }),
});

const arbRowPlan: fc.Arbitrary<RowPlan> = fc.record({
  gap: fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, { arbitrary: fc.nat(3), weight: 1 }),
  availabilityZone: fc.oneof(
    { arbitrary: fc.constant(null), weight: 1 },
    { arbitrary: arbAnyText, weight: 3 },
  ),
  sortKey: fc.nat(),
  racks: fc.array(arbRackPlan, { maxLength: 4 }),
});

/** A number of Rack_Slots that the file may set, from `min` to the largest allowed. */
function arbSlotCount(min: number): fc.Arbitrary<number> {
  const low = Math.max(min, RACK_SLOT_COUNT_RANGE.min);
  return fc.oneof(
    fc.constantFrom(low, RACK_SLOT_COUNT_RANGE.max),
    fc.integer({ min: low, max: RACK_SLOT_COUNT_RANGE.max }),
  );
}

/** The layout options that a file sets: absent, empty, or some values, each leaving room. */
function arbFileOptions(
  rackKinds: readonly ResolvedRackKind[],
  tallest: (rackKind: KindName) => number,
): fc.Arbitrary<Partial<LayoutOptions> | undefined> {
  const others = rackKinds.filter(
    ({ name }) => name !== COMPUTE_KINDS.hostRack && name !== COMPUTE_KINDS.vmRack,
  );
  const rackKindSlots = fc
    .record(Object.fromEntries(others.map(({ name }) => [name, arbSlotCount(tallest(name))])), {
      requiredKeys: [],
    })
    .map(
      (slots): Record<string, number> =>
        Object.fromEntries(
          Object.entries(slots).filter(
            (entry): entry is [string, number] => entry[1] !== undefined,
          ),
        ),
    );
  const { min, max } = CORE_SETTING_RANGES.racksPerRow;
  return fc.option(
    fc
      .record(
        {
          hostSlotsPerRack: arbSlotCount(tallest(COMPUTE_KINDS.hostRack)),
          vmSlotsPerRack: arbSlotCount(tallest(COMPUTE_KINDS.vmRack)),
          racksPerRow: fc.oneof(fc.constantFrom(min, 2, max), fc.integer({ min, max })),
          rackKindSlots,
        },
        { requiredKeys: [] },
      )
      .map((options): Partial<LayoutOptions> => ({ ...options })),
    { nil: undefined },
  );
}

/** A valid Layout_Definition file over the given declarations. */
export function arbLayoutDefinitionFileFor(
  declarations: DefinitionFileDeclarations,
): fc.Arbitrary<LayoutDefinitionFileCase> {
  const { registry } = declarations;
  const rackKinds = registry.declarations.flatMap((declaration) => declaration.rackKinds);
  const heights = new Map<KindName, number>(
    registry.declarations.flatMap(({ equipmentKinds }) =>
      equipmentKinds.map(({ name, decl }): [KindName, number] => [name, decl.height]),
    ),
  );
  const tallest = (rackKind: KindName): number => {
    const holder = rackKinds.find(({ name }) => name === rackKind);
    return Math.max(
      1,
      ...(holder?.decl.equipmentKinds ?? []).map((name) => heights.get(name) ?? 1),
    );
  };
  const baseOptions = resolveLayoutOptions({ registry, config: {}, layoutDefinition: null });

  return fc
    .record({
      options: arbFileOptions(rackKinds, tallest),
      rows: fc.array(arbRowPlan, { maxLength: 5 }),
    })
    .chain(({ options, rows: rowPlans }) => {
      const effectiveOptions = resolveLayoutOptions({
        registry,
        config: {},
        layoutDefinition: options === undefined ? null : { options },
      });
      const rows: { sortKey: number; item: LayoutDefinitionRow }[] = [];
      const racks: { sortKey: number; item: LayoutDefinitionRack }[] = [];
      const entries: { sortKey: number; item: Omit<LayoutDefinitionEntry, "providerId"> }[] = [];
      let rowPosition = 0;
      for (const rowPlan of rowPlans) {
        rowPosition += 1 + rowPlan.gap;
        rows.push({
          sortKey: rowPlan.sortKey,
          item: { position: rowPosition, availabilityZone: rowPlan.availabilityZone },
        });
        let rackPosition = 0;
        for (const rackPlan of rowPlan.racks) {
          rackPosition += 1 + rackPlan.gap;
          const rackKind = rackKinds[rackPlan.kindPick % rackKinds.length];
          if (rackPosition > effectiveOptions.racksPerRow || rackKind === undefined) {
            break;
          }
          racks.push({
            sortKey: rackPlan.sortKey,
            item: { rowPosition, position: rackPosition, rackKind: rackKind.name },
          });
          const slots = slotCountIn(effectiveOptions, rackKind.name) ?? rackKind.slotCount;
          const fitting = rackKind.decl.equipmentKinds.filter(
            (name) => (heights.get(name) ?? 1) <= slots,
          );
          let nextFree = 1;
          for (const entryPlan of rackPlan.entries) {
            const equipmentKind = fitting[entryPlan.kindPick % fitting.length];
            if (equipmentKind === undefined) {
              break;
            }
            const firstSlot = nextFree + entryPlan.gap;
            const height = heights.get(equipmentKind) ?? 1;
            if (firstSlot + height - 1 > slots) {
              break;
            }
            entries.push({
              sortKey: entryPlan.sortKey,
              item: { equipmentKind, rowPosition, rackPosition, firstSlot },
            });
            nextFree = firstSlot + height;
          }
        }
      }
      const placed = bySortKey(entries);
      return fc
        .record({
          providerIds: fc.uniqueArray(arbNonBlankText, {
            minLength: placed.length,
            maxLength: placed.length,
          }),
          connectionId: arbNonBlankText,
          regionName: arbNonBlankText,
          textPlan: arbTextPlan,
        })
        .map(({ providerIds, connectionId, regionName, textPlan }): LayoutDefinitionFileCase => {
          const definition: LayoutDefinition = {
            connectionId: connectionId as ConnectionId,
            regionName,
            ...(options === undefined ? {} : { options }),
            rows: bySortKey(rows),
            racks: bySortKey(racks),
            entries: placed.map((entry, index) => ({
              providerId: providerIds[index] as ProviderId,
              ...entry,
            })),
          };
          return {
            ...declarations,
            declaredKinds: declaredLayoutKindsOf(registry),
            baseOptions,
            effectiveOptions,
            definition,
            text: renderJson(definition, textPlan),
          };
        });
    });
}

/** Valid Layout_Definition files over generated sets of enabled declarations (Property 1). */
export const arbLayoutDefinitionFile: fc.Arbitrary<LayoutDefinitionFileCase> =
  arbDefinitionFileDeclarations.chain(arbLayoutDefinitionFileFor);

// ---------------------------------------------------------------------------------------------
// Topology_Definition files
// ---------------------------------------------------------------------------------------------

type EntryList = "entities" | "components" | "links" | "memberships";

interface ListedField {
  readonly name: string;
  readonly valueType: FieldValueType;
  readonly required: boolean;
}

/** A kind that an enabled declaration lists as a Topology_Definition entry, as the parser reads it. */
interface ListedKind {
  readonly list: EntryList;
  readonly kind: KindName;
  readonly fields: readonly ListedField[];
  /** For an entity kind: whether an Equipment_Kind represents it. */
  readonly hasEquipment: boolean;
  /**
   * The kinds of the items that the entry references: for a Component, the entity kinds whose
   * Equipment the Component_Kind lists; for a Link, its Component_Kinds; for a membership, the
   * member kinds (an Equipment_Kind given by its entity kind).
   */
  readonly targets: readonly KindName[];
  /** For a membership: the kind of the Group_Entity. */
  readonly groupKind?: KindName;
}

/** The kinds listed as Topology_Definition entries, with the first listing of each kind kept. */
function listedKindsOf(declarations: readonly ExtensionDeclaration[]): ListedKind[] {
  const all = {
    entityKinds: declarations.flatMap((d) => d.entityKinds),
    equipmentKinds: declarations.flatMap((d) => d.equipmentKinds),
    componentKinds: declarations.flatMap((d) => d.componentKinds),
    linkKinds: declarations.flatMap((d) => d.linkKinds),
    associationKinds: declarations.flatMap((d) => d.associationKinds),
  };
  const entityOfEquipment = new Map<KindName, KindName>(
    all.equipmentKinds.map(({ name, entityKind }) => [name, entityKind]),
  );
  const fieldsOf = (fields: readonly { name: string; valueType: FieldValueType }[]) =>
    new Map(fields.map(({ name, valueType }) => [name, valueType]));
  const listed = new Map<KindName, ListedKind>();
  for (const entry of declarations.flatMap((d) => d.topologyEntries)) {
    if (listed.has(entry.kind)) {
      continue;
    }
    const pick = (types: Map<string, FieldValueType>): ListedField[] => {
      const fields: ListedField[] = [];
      for (const field of entry.fields) {
        const valueType = types.get(field.name);
        if (valueType !== undefined && !fields.some(({ name }) => name === field.name)) {
          fields.push({ name: field.name, valueType, required: field.required === true });
        }
      }
      return fields;
    };
    const entity = all.entityKinds.find(({ name }) => name === entry.kind);
    const component = all.componentKinds.find(({ name }) => name === entry.kind);
    const link = all.linkKinds.find(({ name }) => name === entry.kind);
    const association = all.associationKinds.find(({ name }) => name === entry.kind);
    if (entity !== undefined) {
      listed.set(entry.kind, {
        list: "entities",
        kind: entry.kind,
        fields: pick(fieldsOf(entity.fields)),
        hasEquipment: all.equipmentKinds.some(({ entityKind }) => entityKind === entry.kind),
        targets: [],
      });
    } else if (component !== undefined) {
      listed.set(entry.kind, {
        list: "components",
        kind: entry.kind,
        fields: pick(fieldsOf(component.fields)),
        hasEquipment: false,
        targets: component.equipmentKinds.flatMap((name) => {
          const entityKind = entityOfEquipment.get(name);
          return entityKind === undefined ? [] : [entityKind];
        }),
      });
    } else if (link !== undefined) {
      listed.set(entry.kind, {
        list: "links",
        kind: entry.kind,
        fields: pick(fieldsOf(link.fields)),
        hasEquipment: false,
        targets: link.componentKinds,
      });
    } else if (association?.membershipGroupEntityKind !== undefined) {
      listed.set(entry.kind, {
        list: "memberships",
        kind: entry.kind,
        fields: [],
        hasEquipment: false,
        targets: (association.memberKinds ?? []).map((name) => entityOfEquipment.get(name) ?? name),
        groupKind: association.membershipGroupEntityKind,
      });
    }
  }
  return [...listed.values()];
}

/** The `fields` of an entry: every required field, some optional ones, absent where none is required. */
function arbFields(listed: ListedKind): fc.Arbitrary<FieldValues | undefined> {
  const required = listed.fields.filter((field) => field.required).map(({ name }) => name);
  const values = fc
    .record(
      Object.fromEntries(
        listed.fields.map((field) => [field.name, arbFieldValue(field.valueType)]),
      ),
      { requiredKeys: required },
    )
    .map((fields): FieldValues => ({ ...fields }) as FieldValues);
  return required.length > 0 ? values : fc.option(values, { nil: undefined });
}

interface EntryPlanOf {
  readonly listed: ListedKind;
  readonly name: string;
  readonly availabilityZone: string;
  readonly fields: FieldValues | undefined;
  /** Picks the referenced items: the owner, the two Components, or the member and the group. */
  readonly picks: readonly [number, number];
  readonly sortKey: number;
}

function arbEntryPlans(listed: ListedKind, complete: boolean): fc.Arbitrary<EntryPlanOf[]> {
  return fc.array(
    fc.record({
      listed: fc.constant(listed),
      name: arbAnyText,
      availabilityZone: fc.oneof(
        { arbitrary: fc.constant("none"), weight: 1 },
        { arbitrary: arbNonBlankText, weight: 3 },
      ),
      fields: arbFields(listed),
      picks: fc.tuple(fc.nat(), fc.nat()),
      sortKey: fc.nat(),
    }),
    { minLength: complete ? 1 : 0, maxLength: 4 },
  );
}

/** Copies `fields` onto an entry where they are given. */
function withFields<T extends object>(entry: T, fields: FieldValues | undefined): T {
  return fields === undefined ? entry : { ...entry, fields };
}

/** A valid Topology_Definition file over the given declarations. */
export function arbTopologyDefinitionFileFor(
  declarations: DefinitionFileDeclarations,
): fc.Arbitrary<TopologyDefinitionFileCase> {
  const listed = listedKindsOf(declarations.declarations);
  return fc
    .boolean()
    .chain((complete) =>
      fc.tuple(...listed.map((kind) => arbEntryPlans(kind, complete))).map((plans) => plans.flat()),
    )
    .chain((plans) =>
      fc
        .record({
          providerIds: fc.uniqueArray(arbNonBlankText, {
            minLength: plans.length,
            maxLength: plans.length,
          }),
          connectionId: arbNonBlankText,
          regionName: arbNonBlankText,
          textPlan: arbTextPlan,
        })
        .map(({ providerIds, connectionId, regionName, textPlan }): TopologyDefinitionFileCase => {
          const ids = providerIds as ProviderId[];
          const idAt = (index: number): ProviderId => ids[index] as ProviderId;
          const entities: { sortKey: number; item: TopologyEntityEntry }[] = [];
          const components: { sortKey: number; item: TopologyComponentEntry }[] = [];
          const links: { sortKey: number; item: TopologyLinkEntry }[] = [];
          const memberships: { sortKey: number; item: TopologyMembershipEntry }[] = [];
          const indexed = plans.map((plan, index) => ({ plan, id: idAt(index) }));
          const ofList = (list: EntryList) =>
            indexed.filter(({ plan }) => plan.listed.list === list);

          for (const { plan, id } of ofList("entities")) {
            const entry: TopologyEntityEntry = {
              kind: plan.listed.kind,
              id,
              name: plan.name,
              region: regionName,
              ...(plan.listed.hasEquipment ? { availabilityZone: plan.availabilityZone } : {}),
            };
            entities.push({ sortKey: plan.sortKey, item: withFields(entry, plan.fields) });
          }
          for (const { plan, id } of ofList("components")) {
            const owners = entities.filter(({ item }) => plan.listed.targets.includes(item.kind));
            const owner = owners[plan.picks[0] % Math.max(1, owners.length)];
            if (owner === undefined) {
              continue;
            }
            const entry: TopologyComponentEntry = {
              kind: plan.listed.kind,
              id,
              name: plan.name,
              entityId: owner.item.id,
            };
            components.push({ sortKey: plan.sortKey, item: withFields(entry, plan.fields) });
          }
          for (const { plan, id } of ofList("links")) {
            const ends = components.filter(({ item }) => plan.listed.targets.includes(item.kind));
            if (ends.length < 2) {
              continue;
            }
            const first = plan.picks[0] % ends.length;
            const other = plan.picks[1] % (ends.length - 1);
            const second = other >= first ? other + 1 : other;
            const entry: TopologyLinkEntry = {
              kind: plan.listed.kind,
              id,
              componentIds: [
                (ends[first] as (typeof ends)[number]).item.id,
                (ends[second] as (typeof ends)[number]).item.id,
              ],
            };
            links.push({ sortKey: plan.sortKey, item: withFields(entry, plan.fields) });
          }
          const seen = new Set<string>();
          for (const { plan } of ofList("memberships")) {
            const members = [...entities, ...components, ...links].filter(({ item }) =>
              plan.listed.targets.includes(item.kind),
            );
            const groups = entities.filter(({ item }) => item.kind === plan.listed.groupKind);
            const member = members[plan.picks[0] % Math.max(1, members.length)];
            const group = groups[plan.picks[1] % Math.max(1, groups.length)];
            if (member === undefined || group === undefined) {
              continue;
            }
            const key = JSON.stringify([plan.listed.kind, member.item.id, group.item.id]);
            if (seen.has(key)) {
              continue;
            }
            seen.add(key);
            memberships.push({
              sortKey: plan.sortKey,
              item: {
                associationKind: plan.listed.kind,
                memberId: member.item.id,
                groupEntityId: group.item.id,
              },
            });
          }

          const file: TopologyDefinitionFile = {
            connectionId: connectionId as ConnectionId,
            regionName,
            entities: bySortKey(entities),
            components: bySortKey(components),
            links: bySortKey(links),
            memberships: bySortKey(memberships),
          };
          return { ...declarations, file, text: renderJson(file, textPlan) };
        }),
    );
}

/** Valid Topology_Definition files over generated sets of enabled declarations (Property 3). */
export const arbTopologyDefinitionFile: fc.Arbitrary<TopologyDefinitionFileCase> =
  arbDefinitionFileDeclarations.chain(arbTopologyDefinitionFileFor);
