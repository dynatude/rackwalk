// fast-check arbitrary for sequences of backend states of one Data_Hall and the `hall` parts
// between them (hall-view tasks.md, task 3.3; design.md, Testing Strategy, Property 17).
//
// `arbStateSequence` draws a model of the Data_Hall (`hall-state.ts`), changes it a little at each
// step, and builds the Layout and state of every model: the backend states S0 to Sn. The part
// between two neighbouring states comes from the test-only diff (`state-diff.ts`), so applying
// `parts[j]` to the displayed state of `states[j]` should give that of `states[j + 1]`. Each step
// makes one to three changes: an entity, Component, or Link added or removed (a removal takes
// its Components, their Links, its relationships, and the memberships in it along), fields or a
// Health_Signal changed, an Equipment item moved to another Availability_Zone or Rack_Slot, a VM
// moved to another Host, a pair relationship or a membership added or removed, or the
// Cloud_Connection_Status or the Capability_Set changed. A step may also change nothing.
import { COMPUTE_KINDS, type HallPart, type LayoutAndState } from "@rackwalk/contract";
import fc from "fast-check";
import { diffLayoutAndState } from "../state-diff.js";
import type { PublicDeclarationSet } from "./declarations.js";
import {
  addComponent,
  addEntity,
  addLink,
  allFeatures,
  buildLayoutAndState,
  type Gen,
  genConnectionStatus,
  genDangling,
  genFields,
  genHallModel,
  genHosting,
  genStatus,
  type HallModel,
  type HallStateOptions,
  hostsInZoneOf,
  itemsOfKinds,
  pick,
} from "./hall-state.js";

/** Backend states S0 to Sn and the parts between them: `parts[j]` takes `states[j]` to `states[j + 1]`. */
export interface StateSequence {
  readonly states: readonly LayoutAndState[];
  readonly parts: readonly HallPart[];
}

export interface StateSequenceOptions extends HallStateOptions {
  /** The fewest parts; default 1. */
  readonly minSteps?: number;
  /** The most parts; default 4. */
  readonly maxSteps?: number;
}

const MUTATIONS = [
  "add-entity",
  "remove-entity",
  "change-entity",
  "move-entity",
  "add-component",
  "remove-component",
  "change-component",
  "add-link",
  "remove-link",
  "change-link",
  "rehost",
  "toggle-pair",
  "toggle-membership",
  "connection-status",
  "capability-set",
  "nothing",
] as const;

type Mutation = (typeof MUTATIONS)[number];

/** Removes the items and everything that depends on them from the model. */
export function removeItems(model: HallModel, removed: Set<string>): void {
  model.entities = model.entities.filter((e) => !removed.has(e.providerId));
  for (const c of model.components) {
    if (removed.has(c.entity)) removed.add(c.providerId);
  }
  model.components = model.components.filter((c) => !removed.has(c.providerId));
  for (const l of model.links) {
    if (removed.has(l.endpoints[0]) || removed.has(l.endpoints[1])) removed.add(l.providerId);
  }
  model.links = model.links.filter((l) => !removed.has(l.providerId));
  model.pairs = model.pairs.filter((p) => !removed.has(p.holder) && !removed.has(p.other));
  model.memberships = model.memberships.filter(
    (m) => !removed.has(m.member) && !removed.has(m.group),
  );
}

/** Applies one mutation to the model; a mutation that does not apply changes nothing. */
function mutate(g: Gen, set: PublicDeclarationSet, model: HallModel, mutation: Mutation): void {
  const { structure } = set;
  switch (mutation) {
    case "add-entity": {
      const entity = addEntity(g, set, model, pick(g, structure.entityKinds));
      if (entity.kind === COMPUTE_KINDS.vm) {
        genHosting(g, model, entity);
      }
      return;
    }
    case "remove-entity": {
      if (model.entities.length > 0) {
        removeItems(model, new Set([pick(g, model.entities).providerId]));
      }
      return;
    }
    case "change-entity": {
      if (model.entities.length > 0) {
        const entity = pick(g, model.entities);
        const info = structure.entityKinds.find((ek) => ek.name === entity.kind);
        if (g(fc.boolean)) {
          entity.status = genStatus(g);
        } else {
          entity.fields = genFields(g, entity.kind, info?.fields ?? []);
        }
      }
      return;
    }
    case "move-entity": {
      const placed = model.entities.filter((e) => e.zone !== undefined);
      if (placed.length === 0) return;
      const entity = pick(g, placed);
      const zoned = entity.zone !== "none";
      if (zoned && model.zones.length > 1 && g(fc.boolean)) {
        entity.zone = pick(g, model.zones);
        // A Host or VM that changes zone keeps no Hosting_Association across zones.
        model.pairs = model.pairs.filter(
          (p) =>
            p.kind !== COMPUTE_KINDS.hostingAssociation ||
            (p.holder !== entity.providerId && p.other !== entity.providerId),
        );
      } else {
        entity.gap = 1 - entity.gap;
      }
      return;
    }
    case "add-component": {
      const ck =
        structure.componentKinds.length > 0 ? pick(g, structure.componentKinds) : undefined;
      if (ck === undefined) return;
      const owners = itemsOfKinds(set, model, ck.equipmentKinds).filter((pid) =>
        model.entities.some((e) => e.providerId === pid),
      );
      if (owners.length > 0) {
        addComponent(g, set, model, ck.name, pick(g, owners));
      }
      return;
    }
    case "remove-component": {
      if (model.components.length > 0) {
        removeItems(model, new Set([pick(g, model.components).providerId]));
      }
      return;
    }
    case "change-component": {
      if (model.components.length > 0) {
        const component = pick(g, model.components);
        const info = structure.componentKinds.find((ck) => ck.name === component.kind);
        if (g(fc.boolean)) {
          component.status = genStatus(g);
        } else {
          component.fields = genFields(g, component.kind, info?.fields ?? []);
        }
      }
      return;
    }
    case "add-link": {
      if (structure.linkKinds.length > 0) {
        addLink(g, set, model, pick(g, structure.linkKinds).name);
      }
      return;
    }
    case "remove-link": {
      if (model.links.length > 0) {
        removeItems(model, new Set([pick(g, model.links).providerId]));
      }
      return;
    }
    case "change-link": {
      if (model.links.length > 0) {
        const link = pick(g, model.links);
        const info = structure.linkKinds.find((lk) => lk.name === link.kind);
        if (g(fc.boolean)) {
          link.status = genStatus(g);
        } else {
          link.fields = genFields(g, link.kind, info?.fields ?? []);
        }
      }
      return;
    }
    case "rehost": {
      const vms = model.entities.filter((e) => e.kind === COMPUTE_KINDS.vm);
      if (vms.length === 0) return;
      const vm = pick(g, vms);
      model.pairs = model.pairs.filter(
        (p) => p.kind !== COMPUTE_KINDS.hostingAssociation || p.holder !== vm.providerId,
      );
      if (hostsInZoneOf(model, vm).length > 0) {
        genHosting(g, model, vm);
      }
      return;
    }
    case "toggle-pair": {
      const kinds = structure.pairKinds.filter(
        (pk) => pk.name !== COMPUTE_KINDS.hostingAssociation,
      );
      if (kinds.length === 0) return;
      const pk = pick(g, kinds);
      const holders = itemsOfKinds(set, model, pk.holderKinds);
      if (holders.length === 0) return;
      const holder = pick(g, holders);
      const others = itemsOfKinds(set, model, pk.otherEndKinds).filter((pid) => pid !== holder);
      if (others.length === 0) return;
      const other = pick(g, others);
      const existing = model.pairs.findIndex(
        (p) => p.kind === pk.name && p.holder === holder && p.other === other,
      );
      if (existing >= 0) {
        model.pairs.splice(existing, 1);
      } else {
        if (pk.atMostOneOtherEnd) {
          model.pairs = model.pairs.filter((p) => p.kind !== pk.name || p.holder !== holder);
        }
        model.pairs.push({ kind: pk.name, holder, other });
      }
      return;
    }
    case "toggle-membership": {
      if (structure.membershipKinds.length === 0) return;
      const mk = pick(g, structure.membershipKinds);
      const groups = model.entities.filter((e) => e.kind === mk.groupEntityKind);
      const members = itemsOfKinds(set, model, mk.memberKinds);
      if (groups.length === 0 || members.length === 0) return;
      const group = pick(g, groups).providerId;
      const member = pick(g, members);
      const existing = model.memberships.findIndex((m) => m.group === group && m.member === member);
      if (existing >= 0) {
        model.memberships.splice(existing, 1);
      } else {
        model.memberships.push({ member, group });
      }
      return;
    }
    case "connection-status": {
      model.connectionStatus = genConnectionStatus(g, model.now);
      return;
    }
    case "capability-set": {
      const feature = pick(g, allFeatures(set));
      model.capabilitySet = model.capabilitySet.includes(feature)
        ? model.capabilitySet.filter((f) => f !== feature)
        : allFeatures(set).filter((f) => f === feature || model.capabilitySet.includes(f));
      return;
    }
    case "nothing":
      return;
  }
}

/** Draws backend states S0 to Sn of one Data_Hall over the set and derives the parts between them. */
export function genStateSequence(
  g: Gen,
  set: PublicDeclarationSet,
  options: StateSequenceOptions = {},
): StateSequence {
  const steps = g(fc.integer, { min: options.minSteps ?? 1, max: options.maxSteps ?? 4 });
  let model = genHallModel(g, set, options);
  const build = (m: HallModel): LayoutAndState => {
    const state = buildLayoutAndState(set, m);
    if (options.dangling === true) {
      genDangling(g, set, state);
    }
    return state;
  };
  const states: LayoutAndState[] = [build(model)];
  for (let step = 0; step < steps; step += 1) {
    // The receipt time stays the same, so an unchanged record stays equal and is not resent.
    model = structuredClone(model);
    const count = g(fc.integer, { min: 1, max: 3 });
    for (let i = 0; i < count; i += 1) {
      mutate(g, set, model, g(fc.constantFrom, ...MUTATIONS));
    }
    states.push(build(model));
  }
  const parts = states.slice(1).map((state, j) => {
    const previous = states[j];
    if (previous === undefined) {
      throw new Error("missing state");
    }
    return diffLayoutAndState(previous, state);
  });
  return { states, parts };
}

/** Backend states S0 to Sn of one Data_Hall over the set, with the parts P1 to Pn between them. */
export function arbStateSequence(
  set: PublicDeclarationSet,
  options: StateSequenceOptions = {},
): fc.Arbitrary<StateSequence> {
  return fc.gen().map((g) => genStateSequence(g, set, options));
}
