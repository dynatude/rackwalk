// The Extension_Registry (design.md, "Extension_Registry", design choices 4, 9, and 16, and Error
// Handling, "Startup faults"; Req 3.29, 4.13, 8.23, 9.1, 9.2, 9.9, 9.22, 9.25, 9.27, 9.29, 9.30,
// 9.33). A pure builder, no I/O.
//
// `buildExtensionRegistry` takes the parsed Backend_Configuration and the compiled Extension
// modules (by default the list of `modules.ts`; tests pass the fixture Extension in a list of their
// own). It enables each module whose section of the Backend_Configuration enables it and each
// module that the Backend_Configuration does not mention whose declaration states
// `enabledByDefault` (Req 9.1, 9.33), runs the declaration validator of `validate-declarations.ts`
// over the enabled declarations and the configured values, resolves the cross-references of the
// declarations, binds the setting values into the default Health_Rules, and returns the registry.
//
// Startup faults are returned, never thrown: the result is either the registry or every startup
// fault found, each a structured value with a message that names the Extensions and kinds
// concerned. The entry point (task 16.4) writes the messages and exits with a non-zero code before
// it accepts connections. The faults found here, beside those of the validator:
// - `unknown-extension`: the Backend_Configuration names an Extension that no compiled module
//   provides, and its section does not set `enabled` to false. A section with `enabled: false` for
//   an Extension that the build does not hold is ignored, because a disabled Extension has no
//   effect (design choice 4); a section without `enabled` counts as enabling it, because the
//   default of an Extension without a declaration is unknown and a misspelled name would otherwise
//   drop the Extension's settings without notice.
// - `duplicate-module`: the module list holds two modules with one Extension name. The first of
//   them is used for every other check, so the duplicate brings no further faults.
// - `ambiguous-equipment-kind`: two enabled Equipment_Kinds represent one entity kind, so the
//   Equipment_Kind of an entity cannot be resolved; each entity has one Equipment item.
// - `unresolved-health-condition` and `undeclared-rule-setting`: a default Health_Rule names a
//   condition function that its module does not provide, or a setting that its declaration does not
//   declare, so the rule cannot be bound (Req 9.27).
// Every message holds declaration data and Backend_Configuration keys only, never a credential.
//
// A default Health_Rule applies to the entity kinds, Component_Kinds, and Link_Kinds of its own
// declaration only (design choice 9): `healthRulesFor` leaves out any other kind that a rule lists.
// The features of a kind are those of every enabled declaration that assign the kind to a feature,
// together with the feature that a pair Association_Kind names, and the Operations of a feature are
// those that the feature lists together with those that name the feature; where two declarations
// declare one feature identifier, its kinds and Operations are the union of both (Req 9.35 speaks
// of features that only a disabled Extension declares).
import {
  type AssociationKindDecl,
  type BackendConfig,
  CORE_SETTING_RANGES,
  type ComponentKindDecl,
  DEFAULT_RACK_POSITION,
  DEFAULT_ROW_PLACEMENT,
  type EntityKindDecl,
  type EquipmentKindDecl,
  type ExpectTrue,
  type ExtensionDeclaration,
  type ExtensionDeclarationPublic,
  type ExtensionModule,
  type FeatureId,
  type FieldDecl,
  type FieldDeclPublic,
  type HealthCondition,
  type HealthConditionInput,
  type HealthRuleId,
  type HealthState,
  type KindName,
  type LinkKindDecl,
  type OperationDecl,
  type OperationName,
  type OperationPublic,
  type OperationValidityTable,
  type RackKindDecl,
  type RackPosition,
  type RowPlacement,
} from "@rackwalk/contract";
import { EXTENSION_MODULES } from "./modules.js";
import {
  type ConfiguredSimulationCounts,
  type ConfiguredSlotCounts,
  type DeclarationFault,
  inEffectSlotCount,
  validateDeclarations,
} from "./validate-declarations.js";

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

/** The section of one Extension in the Backend_Configuration (`extensionConfigSchema`). */
export interface RegistryExtensionConfig {
  /** Absent means the declaration's `enabledByDefault` (Req 9.33). */
  readonly enabled?: boolean | undefined;
  /** The configured value of each setting, by setting name (Req 9.25). */
  readonly settings?: Readonly<Record<string, number>> | undefined;
}

/** The parts of one Cloud_Connection of the Backend_Configuration that the registry checks. */
export interface RegistryConnectionConfig {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly adapterType: string;
  /** The Simulated_Adapter settings, with the simulation counts of each Extension (Req 1.26, 1.28). */
  readonly simulated?:
    | {
        readonly extensionCounts?:
          | Readonly<Record<string, Readonly<Record<string, number>>>>
          | undefined;
      }
    | undefined;
}

/**
 * The parts of the Backend_Configuration that the registry reads. A parsed `BackendConfig` is one;
 * each part that is absent takes the default that the Backend_Configuration schema gives it.
 */
export interface RegistryConfig {
  /** The section of each Extension, by Extension name. */
  readonly extensions?: Readonly<Record<string, RegistryExtensionConfig>>;
  /** Host_Slots_Per_Rack, the number of Rack_Slots of Host_Rack (design choice 16). */
  readonly hostSlotsPerRack?: number;
  /** VM_Slots_Per_Rack, the number of Rack_Slots of VM_Rack (design choice 16). */
  readonly vmSlotsPerRack?: number;
  /** The number of Rack_Slots of each other Rack_Kind, by Rack_Kind name (Req 9.2). */
  readonly rackKindSlots?: Readonly<Record<string, number>>;
  /** The Cloud_Connections, whose Simulated_Adapter settings set simulation counts. */
  readonly cloudConnections?: readonly RegistryConnectionConfig[];
  /** The configured Health_Rules, whose summaries the public parts carry (hall-polish Req 11.15). */
  readonly healthRules?: readonly RegistryHealthRuleConfig[];
}

/** The parts of one configured Health_Rule that the registry reads (`configuredHealthRuleSchema`). */
export interface RegistryHealthRuleConfig {
  readonly id: string;
  /** The entity kinds, Component_Kinds, or Link_Kinds that the rule lists. */
  readonly kinds: readonly string[];
  /** The rule's plain summary, 1 to 80 characters, where it has one (hall-polish Req 11.14). */
  readonly summary?: string | undefined;
}

// ---------------------------------------------------------------------------------------------
// Resolved declarations
// ---------------------------------------------------------------------------------------------

/** What every resolved kind has. */
interface ResolvedKindBase {
  readonly name: KindName;
  /** The name of the Extension that declares the kind. */
  readonly extension: string;
  /** The Capability_Set features to which the enabled declarations assign the kind (Req 9.9). */
  readonly features: readonly FeatureId[];
}

/** An entity kind with the Equipment_Kind that represents its entities. */
export interface ResolvedEntityKind extends ResolvedKindBase {
  readonly category: "entity";
  readonly decl: EntityKindDecl;
  /** The Equipment_Kind that represents the entities, or undefined for a kind without Equipment. */
  readonly equipmentKind: KindName | undefined;
  /** Whether the kind is the fallback kind (Req 9.29). */
  readonly fallback: boolean;
}

/** An Equipment_Kind with its row placement in effect. */
export interface ResolvedEquipmentKind extends ResolvedKindBase {
  readonly category: "equipment";
  readonly decl: EquipmentKindDecl;
  /** The declared row placement, else `rows-without-availability-zone` (design choice 10). */
  readonly rowPlacement: RowPlacement;
}

/** A Rack_Kind with its number of Rack_Slots and its position in effect. */
export interface ResolvedRackKind extends ResolvedKindBase {
  readonly category: "rack";
  readonly decl: RackKindDecl;
  /**
   * The number of Rack_Slots in effect before any Layout_Definition (Req 3.29): Host_Slots_Per_Rack
   * for Host_Rack, VM_Slots_Per_Rack for VM_Rack, and for every other Rack_Kind the number that the
   * Backend_Configuration sets, else the declared number (Req 9.2).
   */
  readonly slotCount: number;
  /** The declared position, else `last` (Req 3.33). */
  readonly position: RackPosition;
}

export interface ResolvedComponentKind extends ResolvedKindBase {
  readonly category: "component";
  readonly decl: ComponentKindDecl;
}

export interface ResolvedLinkKind extends ResolvedKindBase {
  readonly category: "link";
  readonly decl: LinkKindDecl;
}

export interface ResolvedAssociationKind extends ResolvedKindBase {
  readonly category: "association";
  readonly decl: AssociationKindDecl;
  /** Whether the Association_Kind is declared as membership in a group entity (Req 9.21). */
  readonly membership: boolean;
}

/** One kind of an enabled declaration, told apart by its category. */
export type ResolvedKind =
  | ResolvedEntityKind
  | ResolvedEquipmentKind
  | ResolvedRackKind
  | ResolvedComponentKind
  | ResolvedLinkKind
  | ResolvedAssociationKind;

/** The categories of kinds, as `ResolvedKind` tells them apart. */
export type KindCategory = ResolvedKind["category"];

/** The item that a default Health_Rule's condition receives, without the setting values. */
export type HealthRuleItemInput = Omit<HealthConditionInput, "settings">;

/**
 * A default Health_Rule with its condition function resolved and the values of the settings that
 * it names bound (Req 4.13, 9.27).
 */
export interface BoundHealthRule {
  /** The identifier that a HealthReason records (Req 4.11). */
  readonly id: HealthRuleId;
  /** The name of the Extension that declares the rule. */
  readonly extension: string;
  /** The entity kinds, Component_Kinds, and Link_Kinds of its declaration that the rule applies to. */
  readonly kinds: readonly KindName[];
  readonly result: HealthState;
  /** The value in effect of each setting that the rule names (Req 9.25, 9.27). */
  readonly settings: Readonly<Record<string, number>>;
  /** Whether the rule matches the item: the condition, given the item and the bound settings. */
  matches(item: HealthRuleItemInput): boolean;
}

/** A Capability_Set feature with the kinds and Operations assigned to it (Req 9.9). */
export interface ResolvedFeature {
  readonly id: FeatureId;
  /** The enabled Extensions that declare the feature. */
  readonly extensions: readonly string[];
  /** The entity kinds, Component_Kinds, Link_Kinds, and Association_Kinds assigned to the feature. */
  readonly kinds: readonly KindName[];
  /** The Operations that are in a Capability_Set exactly when the feature is. */
  readonly operations: readonly OperationName[];
}

/**
 * The registry's form of one enabled Extension: its validated declaration and module, the values
 * in effect of its settings, its default Health_Rules bound, and its kinds resolved.
 */
export interface ResolvedDeclaration {
  readonly name: string;
  /** The validated declaration, data only. */
  readonly declaration: ExtensionDeclaration;
  /** The module's code: condition functions, simulation generator, and Provider_Supports. */
  readonly module: ExtensionModule;
  /** The value in effect of each declared setting: configured, else the declared default (Req 9.25). */
  readonly settings: Readonly<Record<string, number>>;
  /** The default Health_Rules in declaration order, bound (Req 4.13, 9.27). */
  readonly healthRules: readonly BoundHealthRule[];
  /** The features that the declaration declares, its Operations and pair Association_Kinds name included. */
  readonly features: readonly FeatureId[];
  readonly entityKinds: readonly ResolvedEntityKind[];
  readonly equipmentKinds: readonly ResolvedEquipmentKind[];
  readonly rackKinds: readonly ResolvedRackKind[];
  readonly componentKinds: readonly ResolvedComponentKind[];
  readonly linkKinds: readonly ResolvedLinkKind[];
  readonly associationKinds: readonly ResolvedAssociationKind[];
}

/** The registry that the rest of the backend reads (design.md, "Extension_Registry"). */
export interface ExtensionRegistry {
  /** The enabled Extensions, in the order of the module list, so the Compute_Extension comes first. */
  readonly declarations: readonly ResolvedDeclaration[];
  /** Every feature that an enabled declaration declares, in declaration order. */
  readonly features: readonly ResolvedFeature[];
  /** The kind of that name among all kinds of the enabled declarations. */
  kind(name: KindName): ResolvedKind | undefined;
  /** The feature with that identifier, with its kinds and Operations (Req 9.9). */
  feature(id: FeatureId): ResolvedFeature | undefined;
  /**
   * The default Health_Rules of the kind, bound, in evaluation order (Req 4.13, 9.27). Empty for a
   * kind that no enabled declaration declares or that has no default Health_Rule.
   */
  healthRulesFor(kind: KindName): readonly BoundHealthRule[];
  /**
   * The number of Rack_Slots in effect for the Rack_Kind before any Layout_Definition (Req 3.29),
   * or undefined for a name that is no Rack_Kind of an enabled declaration.
   */
  rackKindSlots(kind: KindName): number | undefined;
  /** The parts of each enabled declaration that Rackwalk_Clients receive, frozen (Req 8.23). */
  publicParts(): readonly ExtensionDeclarationPublic[];
  /** The fallback kind of the enabled declarations, of which there is at most one (Req 9.29, 9.30). */
  fallbackKind(): KindName | undefined;
}

// ---------------------------------------------------------------------------------------------
// Faults and results
// ---------------------------------------------------------------------------------------------

/** The startup faults that the registry finds beside those of the validator. */
export const REGISTRY_FAULT_TYPES = [
  /** Two compiled modules with one Extension name. */
  "duplicate-module",
  /** An Extension that the Backend_Configuration does not disable and no compiled module provides. */
  "unknown-extension",
  /** Two Equipment_Kinds that represent one entity kind. */
  "ambiguous-equipment-kind",
  /** A default Health_Rule whose condition function its module does not provide. */
  "unresolved-health-condition",
  /** A default Health_Rule that names a setting its declaration does not declare (Req 9.27). */
  "undeclared-rule-setting",
] as const;

export type RegistryFaultType = (typeof REGISTRY_FAULT_TYPES)[number];

/** One startup fault that the registry finds. Every field holds no credential. */
export interface RegistryFault {
  readonly type: RegistryFaultType;
  /** The names of the Extensions that the fault concerns. */
  readonly extensions: readonly string[];
  /** For `ambiguous-equipment-kind`, the entity kind and then its Equipment_Kinds; else empty. */
  readonly kinds: readonly KindName[];
  /** The default Health_Rule that the fault concerns. */
  readonly healthRule?: HealthRuleId;
  /** The name of the condition function or setting that the fault concerns. */
  readonly setting?: string;
  readonly message: string;
}

/** A startup fault of the registry or of the declaration validator. */
export type ExtensionRegistryFault = RegistryFault | DeclarationFault;

/** The registry, or every startup fault found, in the order: module faults, validator, resolution. */
export type ExtensionRegistryResult =
  | { readonly ok: true; readonly registry: ExtensionRegistry }
  | { readonly ok: false; readonly faults: readonly ExtensionRegistryFault[] };

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** The value of an own key of a record; a key such as `constructor` from the prototype gives none. */
function ownValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** `a`, `a and b`, or `a, b, and c`. */
function joinList(items: readonly string[]): string {
  if (items.length <= 2) {
    return items.join(" and ");
  }
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

/** Appends `item` to the list under `key`, creating the list. */
function pushTo<K, V>(map: Map<K, V[]>, key: K, item: V): void {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [item]);
  } else if (!list.includes(item)) {
    list.push(item);
  }
}

/** Freezes a JSON value and everything it holds. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

const NO_RULES: readonly BoundHealthRule[] = Object.freeze([]);

// ---------------------------------------------------------------------------------------------
// Enabling the Extensions (Req 9.1, 9.33)
// ---------------------------------------------------------------------------------------------

/** The first module of each Extension name, and a fault for each further one. */
function uniqueModules(modules: readonly ExtensionModule[]): {
  byName: Map<string, ExtensionModule>;
  faults: RegistryFault[];
} {
  const byName = new Map<string, ExtensionModule>();
  const faults: RegistryFault[] = [];
  const reported = new Set<string>();
  for (const extensionModule of modules) {
    const { name } = extensionModule.declaration;
    if (!byName.has(name)) {
      byName.set(name, extensionModule);
      continue;
    }
    if (reported.has(name)) {
      continue;
    }
    reported.add(name);
    faults.push({
      type: "duplicate-module",
      extensions: [name],
      kinds: [],
      message: `The build lists more than one Extension module named ${name}; each Extension name may belong to one module only`,
    });
  }
  return { byName, faults };
}

/** Whether the Extension is enabled: as its section states, else as its declaration states. */
function isEnabled(
  declaration: ExtensionDeclaration,
  section: RegistryExtensionConfig | undefined,
): boolean {
  return section?.enabled ?? declaration.enabledByDefault;
}

/** A fault for each section of an Extension that no module provides and that is not disabled. */
function unknownExtensionFaults(
  extensions: Readonly<Record<string, RegistryExtensionConfig>>,
  byName: ReadonlyMap<string, ExtensionModule>,
): RegistryFault[] {
  const provided = [...byName.keys()];
  const providedText =
    provided.length === 0
      ? "this build holds no Extension module"
      : `this build provides the Extensions ${joinList(provided)}`;
  return Object.entries(extensions)
    .filter(([name, section]) => !byName.has(name) && section.enabled !== false)
    .map(([name, section]): RegistryFault => {
      const named =
        section.enabled === true
          ? `enables the Extension ${JSON.stringify(name)}`
          : `has a section for the Extension ${JSON.stringify(name)} that does not disable it`;
      return {
        type: "unknown-extension",
        extensions: [name],
        kinds: [],
        message: `The Backend_Configuration ${named}, but no Extension module of this build provides it; ${providedText}`,
      };
    });
}

/** The simulation counts of each Cloud_Connection with the Simulated_Adapter, for the validator. */
function simulationCountsOf(
  connections: readonly RegistryConnectionConfig[],
): ConfiguredSimulationCounts[] {
  return connections.flatMap((connection, index) => {
    const extensionCounts = connection.simulated?.extensionCounts;
    if (connection.adapterType !== "simulated" || extensionCounts === undefined) {
      return [];
    }
    // The ConfigLoader reports a Cloud_Connection without a name or identifier by its position.
    return [{ connection: connection.name ?? connection.id ?? `#${index + 1}`, extensionCounts }];
  });
}

// ---------------------------------------------------------------------------------------------
// Resolution faults
// ---------------------------------------------------------------------------------------------

/** Two enabled Equipment_Kinds that represent one entity kind. */
function* ambiguousEquipmentFaults(modules: readonly ExtensionModule[]): Generator<RegistryFault> {
  const representing = new Map<KindName, { extension: string; name: KindName }[]>();
  const seen = new Set<KindName>();
  for (const { declaration } of modules) {
    for (const equipment of declaration.equipmentKinds) {
      // A repeated Equipment_Kind name is a duplicate-kind fault of the validator.
      if (seen.has(equipment.name)) {
        continue;
      }
      seen.add(equipment.name);
      pushTo(representing, equipment.entityKind, {
        extension: declaration.name,
        name: equipment.name,
      });
    }
  }
  for (const [entityKind, equipment] of representing) {
    if (equipment.length < 2) {
      continue;
    }
    const extensions = [...new Set(equipment.map(({ extension }) => extension))];
    yield {
      type: "ambiguous-equipment-kind",
      extensions,
      kinds: [entityKind, ...equipment.map(({ name }) => name)],
      message:
        `The ${extensions.length === 1 ? "Extension" : "Extensions"} ${joinList(extensions)} ` +
        `declare the Equipment_Kinds ${joinList(equipment.map(({ name }) => name))} for the ` +
        `entity kind ${entityKind}; at most one Equipment_Kind may represent the entities of an ` +
        "entity kind",
    };
  }
}

/** Default Health_Rules whose condition function or settings do not resolve (Req 9.27). */
function* healthRuleFaults(modules: readonly ExtensionModule[]): Generator<RegistryFault> {
  for (const { declaration, conditions } of modules) {
    const declaredSettings = new Set(declaration.settings.map(({ name }) => name));
    for (const rule of declaration.healthRules) {
      if (typeof ownValue(conditions, rule.condition) !== "function") {
        yield {
          type: "unresolved-health-condition",
          extensions: [declaration.name],
          kinds: [],
          healthRule: rule.id,
          setting: rule.condition,
          message:
            `The Extension ${declaration.name} declares the default Health_Rule ${rule.id} with ` +
            `the condition ${rule.condition}, which the module of the Extension does not provide`,
        };
      }
      for (const setting of new Set(rule.settings ?? [])) {
        if (declaredSettings.has(setting)) {
          continue;
        }
        yield {
          type: "undeclared-rule-setting",
          extensions: [declaration.name],
          kinds: [],
          healthRule: rule.id,
          setting,
          message:
            `The Extension ${declaration.name} declares the default Health_Rule ${rule.id}, which ` +
            `names the setting ${setting}, but the Extension declares no setting named ${setting}`,
        };
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Features (Req 9.9)
// ---------------------------------------------------------------------------------------------

interface FeatureBuilder {
  readonly id: FeatureId;
  readonly extensions: string[];
  readonly kinds: KindName[];
  readonly operations: OperationName[];
}

/** Every feature of the enabled declarations, with the kinds and Operations assigned to it. */
function indexFeatures(
  declarations: readonly ExtensionDeclaration[],
): Map<FeatureId, FeatureBuilder> {
  const features = new Map<FeatureId, FeatureBuilder>();
  const entry = (id: FeatureId, extension: string): FeatureBuilder => {
    let feature = features.get(id);
    if (feature === undefined) {
      feature = { id, extensions: [], kinds: [], operations: [] };
      features.set(id, feature);
    }
    if (!feature.extensions.includes(extension)) {
      feature.extensions.push(extension);
    }
    return feature;
  };
  const add = <T>(list: T[], item: T) => {
    if (!list.includes(item)) {
      list.push(item);
    }
  };
  for (const declaration of declarations) {
    for (const decl of declaration.capabilityFeatures) {
      const feature = entry(decl.id, declaration.name);
      for (const kind of decl.kinds) {
        add(feature.kinds, kind);
      }
      for (const operation of decl.operations) {
        add(feature.operations, operation);
      }
    }
    for (const association of declaration.associationKinds) {
      if (association.feature !== undefined) {
        add(entry(association.feature, declaration.name).kinds, association.name);
      }
    }
    for (const operation of declaration.operations) {
      add(entry(operation.feature, declaration.name).operations, operation.name);
    }
  }
  return features;
}

/**
 * The features that one declaration declares, each with the kinds and Operations that this
 * declaration assigns to it, in declaration order. Unlike the registry's `features`, which unite
 * the parts of every enabled declaration, it holds the declaration's own part only, which the
 * Provider_Support coverage of `adapters/provider-support.ts` checks (Req 9.28).
 */
export function declarationFeatures(declaration: ExtensionDeclaration): readonly ResolvedFeature[] {
  return [...indexFeatures([declaration]).values()];
}

// ---------------------------------------------------------------------------------------------
// Resolving one declaration
// ---------------------------------------------------------------------------------------------

/** What resolving a declaration needs from the whole enabled set. */
interface ResolutionContext {
  readonly slots: ConfiguredSlotCounts;
  readonly extensions: Readonly<Record<string, RegistryExtensionConfig>>;
  /** The features of each kind. */
  readonly kindFeatures: ReadonlyMap<KindName, readonly FeatureId[]>;
  /** The Equipment_Kind that represents each entity kind. */
  readonly equipmentOf: ReadonlyMap<KindName, KindName>;
  readonly fallbackKind: KindName | undefined;
}

/** The value in effect of each declared setting: configured, else the declared default (Req 9.25). */
function settingValues(
  declaration: ExtensionDeclaration,
  section: RegistryExtensionConfig | undefined,
): Record<string, number> {
  return Object.fromEntries(
    declaration.settings.map((setting) => [
      setting.name,
      ownValue(section?.settings, setting.name) ?? setting.default,
    ]),
  );
}

/** The default Health_Rules of a declaration with their conditions and settings bound (Req 9.27). */
function bindHealthRules(
  extensionModule: ExtensionModule,
  settings: Readonly<Record<string, number>>,
): BoundHealthRule[] {
  const { declaration, conditions } = extensionModule;
  // Design choice 9: the rules of a declaration apply to its own kinds that have Health_Signals.
  const ruleKinds = new Set<KindName>([
    ...declaration.entityKinds.map(({ name }) => name),
    ...declaration.componentKinds.map(({ name }) => name),
    ...declaration.linkKinds.map(({ name }) => name),
  ]);
  return declaration.healthRules.map((rule): BoundHealthRule => {
    // The resolution faults guarantee both lookups.
    const condition = ownValue(conditions, rule.condition) as HealthCondition;
    const boundSettings: Readonly<Record<string, number>> = Object.freeze(
      Object.fromEntries((rule.settings ?? []).map((name) => [name, settings[name] as number])),
    );
    return Object.freeze({
      id: rule.id,
      extension: declaration.name,
      kinds: Object.freeze([...new Set(rule.kinds)].filter((kind) => ruleKinds.has(kind))),
      result: rule.result,
      settings: boundSettings,
      matches: (item: HealthRuleItemInput) => condition({ ...item, settings: boundSettings }),
    });
  });
}

function resolveDeclaration(
  extensionModule: ExtensionModule,
  context: ResolutionContext,
): ResolvedDeclaration {
  const { declaration } = extensionModule;
  const extension = declaration.name;
  const base = (name: KindName) => ({
    name,
    extension,
    features: context.kindFeatures.get(name) ?? [],
  });
  const settings = Object.freeze(
    settingValues(declaration, ownValue(context.extensions, extension)),
  );
  const ownFeatures = indexFeatures([declaration]);
  return {
    name: extension,
    declaration,
    module: extensionModule,
    settings,
    healthRules: bindHealthRules(extensionModule, settings),
    features: [...ownFeatures.keys()],
    entityKinds: declaration.entityKinds.map(
      (decl): ResolvedEntityKind => ({
        ...base(decl.name),
        category: "entity",
        decl,
        equipmentKind: context.equipmentOf.get(decl.name),
        fallback: decl.name === context.fallbackKind,
      }),
    ),
    equipmentKinds: declaration.equipmentKinds.map(
      (decl): ResolvedEquipmentKind => ({
        ...base(decl.name),
        category: "equipment",
        decl,
        rowPlacement: decl.rowPlacement ?? DEFAULT_ROW_PLACEMENT,
      }),
    ),
    rackKinds: declaration.rackKinds.map(
      (decl): ResolvedRackKind => ({
        ...base(decl.name),
        category: "rack",
        decl,
        slotCount: inEffectSlotCount(decl, context.slots),
        position: decl.position ?? DEFAULT_RACK_POSITION,
      }),
    ),
    componentKinds: declaration.componentKinds.map(
      (decl): ResolvedComponentKind => ({ ...base(decl.name), category: "component", decl }),
    ),
    linkKinds: declaration.linkKinds.map(
      (decl): ResolvedLinkKind => ({ ...base(decl.name), category: "link", decl }),
    ),
    associationKinds: declaration.associationKinds.map(
      (decl): ResolvedAssociationKind => ({
        ...base(decl.name),
        category: "association",
        decl,
        membership: decl.membershipGroupEntityKind !== undefined,
      }),
    ),
  };
}

function kindsOf(resolved: ResolvedDeclaration): ResolvedKind[] {
  return [
    ...resolved.entityKinds,
    ...resolved.equipmentKinds,
    ...resolved.rackKinds,
    ...resolved.componentKinds,
    ...resolved.linkKinds,
    ...resolved.associationKinds,
  ];
}

// ---------------------------------------------------------------------------------------------
// The public parts (Req 8.23, 9.22)
// ---------------------------------------------------------------------------------------------
// New objects that copy declaration data only: no condition reference, Provider_Support,
// simulation definition, setting, Health_Rule, Topology_Definition entry, or value type. Of the
// Health_Rules, only their summaries go out, by identifier (hall-polish Req 11.15).

function fieldPublic({
  name,
  label,
  forDisplay,
  searchField,
  feature,
}: FieldDecl): FieldDeclPublic {
  return {
    name,
    label,
    ...(forDisplay !== undefined ? { forDisplay } : {}),
    ...(searchField !== undefined ? { searchField } : {}),
    // The feature under which the field is declared, so a client draws what reads the field only
    // with its feature (hall-polish Req 26.17).
    ...(feature !== undefined ? { feature } : {}),
  };
}

function validityPublic({
  stateField,
  validFrom,
  expectedResult,
  entityState,
}: OperationValidityTable): OperationValidityTable {
  return {
    stateField,
    validFrom: [...validFrom],
    expectedResult,
    ...(entityState !== undefined
      ? { entityState: { field: entityState.field, validFrom: [...entityState.validFrom] } }
      : {}),
  };
}

function operationPublic(operation: OperationDecl): OperationPublic {
  const common = {
    name: operation.name,
    targetKind: operation.targetKind,
    validity: validityPublic(operation.validity),
    ...(operation.pendingValue !== undefined ? { pendingValue: operation.pendingValue } : {}),
    feature: operation.feature,
  };
  return operation.disruptive
    ? {
        ...common,
        disruptive: true,
        requiresTypedName: operation.requiresTypedName,
        impactStatement: operation.impactStatement,
      }
    : { ...common, disruptive: false };
}

/**
 * The summaries of the Health_Rules that apply to one Extension's kinds, by Health_Rule identifier
 * (hall-polish Req 11.15): each default rule of the Extension that has a summary, then each
 * configured rule that has one and lists a kind that the Extension declares. Absent where there is
 * none.
 */
function healthRuleSummariesOf(
  resolved: ResolvedDeclaration,
  configured: readonly RegistryHealthRuleConfig[],
): Record<string, string> | undefined {
  // A Map, then `Object.fromEntries`, so that an identifier such as `__proto__` stays an own key.
  const summaries = new Map<string, string>();
  for (const rule of resolved.declaration.healthRules) {
    if (rule.summary !== undefined) {
      summaries.set(rule.id, rule.summary);
    }
  }
  const ownKinds = new Set<string>(kindsOf(resolved).map(({ name }) => name));
  for (const rule of configured) {
    if (rule.summary !== undefined && rule.kinds.some((kind) => ownKinds.has(kind))) {
      summaries.set(rule.id, rule.summary);
    }
  }
  return summaries.size > 0 ? Object.fromEntries(summaries) : undefined;
}

/** The entity kind that each Equipment_Kind of the enabled declarations represents. */
function equipmentEntityKindsOf(
  resolved: readonly ResolvedDeclaration[],
): ReadonlyMap<KindName, KindName> {
  const entityKinds = new Map<KindName, KindName>();
  for (const declaration of resolved) {
    for (const { decl } of declaration.equipmentKinds) {
      entityKinds.set(decl.name, decl.entityKind);
    }
  }
  return entityKinds;
}

/**
 * The record kinds of the members of a membership Association_Kind (network-topology design
 * choice 20): each listed Component_Kind and Link_Kind as it is, and for each listed
 * Equipment_Kind the entity kind it represents, because the client's Equipment records are entity
 * records. The order follows `memberKinds`, without repeats.
 */
function memberRecordKindsOf(
  memberKinds: readonly KindName[],
  equipmentEntityKinds: ReadonlyMap<KindName, KindName>,
): KindName[] {
  const recordKinds = new Set<KindName>();
  for (const kind of memberKinds) {
    recordKinds.add(equipmentEntityKinds.get(kind) ?? kind);
  }
  return [...recordKinds];
}

function publicPartsOf(
  resolved: ResolvedDeclaration,
  configured: readonly RegistryHealthRuleConfig[],
  equipmentEntityKinds: ReadonlyMap<KindName, KindName>,
): ExtensionDeclarationPublic {
  const { declaration } = resolved;
  const healthRuleSummaries = healthRuleSummariesOf(resolved, configured);
  const features = (kind: { readonly features: readonly FeatureId[] }) => [...kind.features];
  return {
    name: resolved.name,
    entityKinds: resolved.entityKinds.map((kind) => ({
      name: kind.name,
      fields: kind.decl.fields.map(fieldPublic),
      features: features(kind),
    })),
    equipmentKinds: resolved.equipmentKinds.map(({ decl }) => ({
      name: decl.name,
      height: decl.height,
      appearanceId: decl.appearanceId,
    })),
    rackKinds: resolved.rackKinds.map(({ decl }) => ({
      name: decl.name,
      overviewAppearanceId: decl.overviewAppearanceId,
    })),
    componentKinds: resolved.componentKinds.map((kind) => ({
      name: kind.name,
      panelFace: kind.decl.panelFace,
      countsTowardEquipment: kind.decl.countsTowardEquipment,
      appearanceId: kind.decl.appearanceId,
      fields: kind.decl.fields.map(fieldPublic),
      features: features(kind),
    })),
    linkKinds: resolved.linkKinds.map((kind) => ({
      name: kind.name,
      route: kind.decl.route,
      appearanceId: kind.decl.appearanceId,
      fields: kind.decl.fields.map(fieldPublic),
      features: features(kind),
    })),
    associationKinds: resolved.associationKinds.map((kind) => ({
      name: kind.name,
      ...(kind.decl.membershipGroupEntityKind !== undefined
        ? {
            membershipGroupEntityKind: kind.decl.membershipGroupEntityKind,
            memberRecordKinds: memberRecordKindsOf(kind.decl.memberKinds, equipmentEntityKinds),
          }
        : {}),
      features: features(kind),
    })),
    ...(declaration.viewLayer !== undefined ? { viewLayer: declaration.viewLayer } : {}),
    operations: declaration.operations.map(operationPublic),
    ...(healthRuleSummaries !== undefined ? { healthRuleSummaries } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------------------------

function createRegistry(
  modules: readonly ExtensionModule[],
  slots: ConfiguredSlotCounts,
  extensions: Readonly<Record<string, RegistryExtensionConfig>>,
  configuredRules: readonly RegistryHealthRuleConfig[],
): ExtensionRegistry {
  const declarations = modules.map(({ declaration }) => declaration);

  const featureIndex = indexFeatures(declarations);
  const kindFeatures = new Map<KindName, FeatureId[]>();
  for (const feature of featureIndex.values()) {
    for (const kind of feature.kinds) {
      pushTo(kindFeatures, kind, feature.id);
    }
  }
  const features = [...featureIndex.values()].map(
    (feature): ResolvedFeature =>
      Object.freeze({
        id: feature.id,
        extensions: Object.freeze([...feature.extensions]),
        kinds: Object.freeze([...feature.kinds]),
        operations: Object.freeze([...feature.operations]),
      }),
  );
  const featureById = new Map(features.map((feature) => [feature.id, feature]));

  const equipmentOf = new Map<KindName, KindName>();
  for (const declaration of declarations) {
    for (const equipment of declaration.equipmentKinds) {
      equipmentOf.set(equipment.entityKind, equipment.name);
    }
  }
  // The validator allows at most one fallback kind among the enabled declarations (Req 9.30).
  const fallbackKind = declarations.find(
    (declaration) => declaration.fallbackKind !== undefined,
  )?.fallbackKind;

  const context: ResolutionContext = { slots, extensions, kindFeatures, equipmentOf, fallbackKind };
  const resolved = modules.map((extensionModule) => resolveDeclaration(extensionModule, context));

  const kinds = new Map<KindName, ResolvedKind>();
  const rules = new Map<KindName, BoundHealthRule[]>();
  for (const declaration of resolved) {
    for (const kind of kindsOf(declaration)) {
      kinds.set(kind.name, kind);
    }
    // Rules of a kind keep declaration order: each kind belongs to one declaration (Req 9.3).
    for (const rule of declaration.healthRules) {
      for (const kind of rule.kinds) {
        pushTo(rules, kind, rule);
      }
    }
  }

  const equipmentEntityKinds = equipmentEntityKindsOf(resolved);
  const publicParts = deepFreeze(
    resolved.map((declaration) =>
      publicPartsOf(declaration, configuredRules, equipmentEntityKinds),
    ),
  );

  return {
    declarations: resolved,
    features,
    kind: (name) => kinds.get(name),
    feature: (id) => featureById.get(id),
    healthRulesFor: (kind) => rules.get(kind) ?? NO_RULES,
    rackKindSlots: (kind) => {
      const resolvedKind = kinds.get(kind);
      return resolvedKind?.category === "rack" ? resolvedKind.slotCount : undefined;
    },
    publicParts: () => publicParts,
    fallbackKind: () => fallbackKind,
  };
}

/**
 * Builds the Extension_Registry from the Backend_Configuration and the compiled Extension modules,
 * or returns every startup fault found (design.md, Error Handling, "Startup faults").
 *
 * @param config The parsed Backend_Configuration, or the parts of it that the registry reads.
 * @param modules The compiled Extension modules; `modules.ts` by default.
 */
export function buildExtensionRegistry(
  config: RegistryConfig,
  modules: readonly ExtensionModule[] = EXTENSION_MODULES,
): ExtensionRegistryResult {
  const extensions = config.extensions ?? {};
  const { byName, faults: moduleFaults } = uniqueModules(modules);

  const enabled = [...byName.values()].filter(({ declaration }) =>
    isEnabled(declaration, ownValue(extensions, declaration.name)),
  );

  const slots: ConfiguredSlotCounts = {
    hostSlotsPerRack: config.hostSlotsPerRack ?? CORE_SETTING_RANGES.hostSlotsPerRack.default,
    vmSlotsPerRack: config.vmSlotsPerRack ?? CORE_SETTING_RANGES.vmSlotsPerRack.default,
    rackKindSlots: config.rackKindSlots ?? {},
  };
  const settings = Object.fromEntries(
    Object.entries(extensions).map(([name, section]) => [name, section.settings ?? {}]),
  );
  const validation = validateDeclarations({
    declarations: enabled.map(({ declaration }) => declaration),
    ...slots,
    settings,
    simulationCounts: simulationCountsOf(config.cloudConnections ?? []),
  });

  const faults: ExtensionRegistryFault[] = [
    ...moduleFaults,
    ...unknownExtensionFaults(extensions, byName),
    ...(validation.ok ? [] : validation.faults),
    ...ambiguousEquipmentFaults(enabled),
    ...healthRuleFaults(enabled),
  ];
  if (faults.length > 0) {
    return { ok: false, faults };
  }
  return {
    ok: true,
    registry: createRegistry(enabled, slots, extensions, config.healthRules ?? []),
  };
}

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type BackendConfigFits = ExpectTrue<BackendConfig extends RegistryConfig ? true : false>;
