// fast-check arbitraries for declarations of related-Hall_Item Health_Signal inputs (Req 4.17 to
// 4.20), for the Property 24 test (task 7.11).
//
// `arbHealthInputsRegistry` takes a registry of `arbInventoryRegistry` and gives every entity kind,
// Component_Kind, and Link_Kind of its enabled declarations new health inputs, the Compute_Extension's
// Host and VM included: per kind, it keeps the declared inputs, removes them, or declares random ones
// that name declared kinds of the right categories, from any enabled declaration. The modules are
// built into a registry again through `buildExtensionRegistry`, so the validator checks every name
// that the new inputs give (Req 9.4). The new inputs change no kind that an Inventory holds, so an
// Inventory of the base registry is also one of the new registry. `fixedEntityInputs` gives chosen
// entity kinds fixed inputs instead, such as a Host that takes its Fixture_Ports and their
// Fixture_Segments, so that a test reaches rare relationships often enough.
//
// The choices are read from a tape, so fast-check shrinks a failing case toward kept inputs.
import {
  COMPUTE_KINDS,
  type ComponentKindDecl,
  type ComponentKindHealthInputs,
  type EntityKindDecl,
  type EntityKindHealthInputs,
  type ExtensionDeclaration,
  type ExtensionModule,
  type KindName,
  type LinkKindDecl,
} from "@rackwalk/contract";
import fc from "fast-check";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type RegistryExtensionConfig,
} from "../../../src/extensions/registry.js";
import { arbInventoryRegistry, TAPE_MAX, Tape } from "./inventory.js";

/** The kind names of the enabled declarations that health inputs may name, per category. */
interface KindPools {
  readonly components: readonly KindName[];
  readonly links: readonly KindName[];
  readonly associations: readonly KindName[];
}

function poolsOf(registry: ExtensionRegistry): KindPools {
  return {
    components: registry.declarations.flatMap((d) => d.componentKinds.map(({ name }) => name)),
    links: registry.declarations.flatMap((d) => d.linkKinds.map(({ name }) => name)),
    // A membership Association_Kind may be no Health_Signal input of a kind (Req 9.37).
    associations: registry.declarations.flatMap((d) =>
      d.associationKinds
        .filter(({ decl }) => decl.membershipGroupEntityKind === undefined)
        .map(({ name }) => name),
    ),
  };
}

/** Some names of the pool, possibly none. */
function someOf(pool: readonly KindName[], tape: Tape): KindName[] {
  return tape.sample(pool, tape.below(pool.length + 1));
}

/** What happens to the declared health inputs of one kind. */
type InputsChoice = "keep" | "remove" | "random";

function choiceOf(tape: Tape): InputsChoice {
  const value = tape.below(4);
  return value === 0 ? "keep" : value === 1 ? "remove" : "random";
}

/** The kind without its `healthInputs`. */
function withoutInputs<T extends { healthInputs?: unknown }>(kind: T): Omit<T, "healthInputs"> {
  const { healthInputs: _, ...rest } = kind;
  return rest;
}

function entityInputs(pools: KindPools, tape: Tape): EntityKindHealthInputs {
  const componentKinds = someOf(pools.components, tape);
  const linkKinds = someOf(pools.links, tape);
  const associationKinds = someOf(pools.associations, tape);
  const members = tape.chance(1, 2);
  return {
    ...(componentKinds.length > 0 ? { componentKinds } : {}),
    ...(linkKinds.length > 0 ? { linkKinds } : {}),
    ...(associationKinds.length > 0 ? { associationKinds } : {}),
    ...(members ? { members } : {}),
  };
}

function componentInputs(pools: KindPools, tape: Tape): ComponentKindHealthInputs {
  const linkKinds = someOf(pools.links, tape);
  const associationKinds = someOf(pools.associations, tape);
  return {
    ...(linkKinds.length > 0 ? { linkKinds } : {}),
    ...(associationKinds.length > 0 ? { associationKinds } : {}),
  };
}

function withEntityInputs(kind: EntityKindDecl, pools: KindPools, tape: Tape): EntityKindDecl {
  switch (choiceOf(tape)) {
    case "keep":
      return kind;
    case "remove":
      return withoutInputs(kind);
    case "random":
      return { ...kind, healthInputs: entityInputs(pools, tape) };
  }
}

function withComponentInputs(
  kind: ComponentKindDecl,
  pools: KindPools,
  tape: Tape,
): ComponentKindDecl {
  switch (choiceOf(tape)) {
    case "keep":
      return kind;
    case "remove":
      return withoutInputs(kind);
    case "random":
      return { ...kind, healthInputs: componentInputs(pools, tape) };
  }
}

function withLinkInputs(kind: LinkKindDecl, tape: Tape): LinkKindDecl {
  switch (choiceOf(tape)) {
    case "keep":
      return kind;
    case "remove":
      return withoutInputs(kind);
    case "random":
      return tape.chance(3, 4) ? { ...kind, healthInputs: { connectedComponents: true } } : kind;
  }
}

export interface HealthInputsOptions {
  /** Entity kinds that get exactly these inputs instead of a generated choice. */
  readonly fixedEntityInputs?: ReadonlyMap<KindName, EntityKindHealthInputs>;
}

function withInputs(
  declaration: ExtensionDeclaration,
  pools: KindPools,
  tape: Tape,
  options: HealthInputsOptions,
): ExtensionDeclaration {
  return {
    ...declaration,
    entityKinds: declaration.entityKinds.map((kind) => {
      const fixed = options.fixedEntityInputs?.get(kind.name);
      return fixed === undefined
        ? withEntityInputs(kind, pools, tape)
        : { ...kind, healthInputs: fixed };
    }),
    componentKinds: declaration.componentKinds.map((kind) =>
      withComponentInputs(kind, pools, tape),
    ),
    linkKinds: declaration.linkKinds.map((kind) => withLinkInputs(kind, tape)),
  };
}

/**
 * The registry with new health inputs for the kinds of its enabled declarations, built again from
 * their modules with every declaration enabled and the settings and slot counts in effect. Throws
 * where the registry rejects the new declarations, which names only declared kinds should never
 * cause.
 */
export function withHealthInputs(
  base: ExtensionRegistry,
  tape: Tape,
  options: HealthInputsOptions = {},
): ExtensionRegistry {
  const pools = poolsOf(base);
  const modules = base.declarations.map(
    ({ module }): ExtensionModule => ({
      ...module,
      declaration: withInputs(module.declaration, pools, tape, options),
    }),
  );
  const extensions: Record<string, RegistryExtensionConfig> = {};
  const rackKindSlots: Record<string, number> = {};
  for (const declaration of base.declarations) {
    extensions[declaration.name] = { enabled: true, settings: declaration.settings };
    for (const { name } of declaration.rackKinds) {
      const slots = base.rackKindSlots(name);
      if (slots !== undefined && name !== COMPUTE_KINDS.hostRack && name !== COMPUTE_KINDS.vmRack) {
        rackKindSlots[name] = slots;
      }
    }
  }
  const hostSlotsPerRack = base.rackKindSlots(COMPUTE_KINDS.hostRack);
  const vmSlotsPerRack = base.rackKindSlots(COMPUTE_KINDS.vmRack);
  const result = buildExtensionRegistry(
    {
      extensions,
      rackKindSlots,
      ...(hostSlotsPerRack === undefined ? {} : { hostSlotsPerRack }),
      ...(vmSlotsPerRack === undefined ? {} : { vmSlotsPerRack }),
    },
    modules,
  );
  if (!result.ok) {
    throw new Error(
      `declarations with generated health inputs: ${result.faults.map(({ message }) => message).join("; ")}`,
    );
  }
  return result.registry;
}

/** A registry of `base` (`arbInventoryRegistry` by default) with new health inputs. */
export function arbHealthInputsRegistry(
  base: fc.Arbitrary<ExtensionRegistry> = arbInventoryRegistry,
  options: HealthInputsOptions = {},
): fc.Arbitrary<ExtensionRegistry> {
  return fc
    .tuple(base, fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 64 }))
    .map(([registry, values]) => withHealthInputs(registry, new Tape(values), options));
}
