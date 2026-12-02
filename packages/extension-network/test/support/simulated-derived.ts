// Splits the output of `NETWORK_SIMULATION.generate` into the generator's own items and the items
// that `deriveVirtualSwitches` gives for the generated Networks and Virtual_Interfaces, which the
// generator appends last (design.md, "The simulation definition", additions of 2026-12-02). The
// subnet-to-virtual-network map is read from the derived uplink cables, so the expected derived
// items are those of the real derivation over the generated Networks and Virtual_Interfaces.
import {
  NETWORK_STATE,
  type ProviderId,
  type RawComponent,
  type RawEntity,
  type RawExtensionItems,
  type RawLink,
} from "@rackwalk/contract";
import { NETWORK_FIELDS, NETWORK_KINDS } from "../../src/declaration.js";
import { type DerivedNetworkItems, deriveVirtualSwitches } from "../../src/virtual-switches.js";

const KIND = NETWORK_STATE.networkKind;

export interface SplitItems {
  /** The items that `deriveVirtualSwitches` gives for the generated Networks and interfaces. */
  readonly expected: DerivedNetworkItems;
  /** The trailing items of the output, as many as `expected` holds of each list. */
  readonly derived: DerivedNetworkItems;
  /** The items before the derived ones. */
  readonly own: { entities: RawEntity[]; components: RawComponent[]; links: RawLink[] };
  /** From each subnet to its virtual network, read from the derived uplink cables. */
  readonly virtualNetworkOf: ReadonlyMap<ProviderId, ProviderId>;
}

function split<T>(items: readonly T[], tail: number): [T[], T[]] {
  const cut = Math.max(0, items.length - tail);
  return [items.slice(0, cut), items.slice(cut)];
}

export function splitDerived(items: RawExtensionItems): SplitItems {
  const entities = items.entities ?? [];
  const components = items.components ?? [];
  const links = items.links ?? [];

  const switchById = new Map(
    entities
      .filter((e) => e.kind === NETWORK_KINDS.switch && e.fields[NETWORK_FIELDS.represents])
      .map((e) => [e.providerId, e]),
  );
  const portSwitch = new Map<ProviderId, RawEntity>();
  for (const component of components) {
    const owner = switchById.get(component.entityProviderId);
    if (component.kind === NETWORK_KINDS.networkPort && owner !== undefined) {
      portSwitch.set(component.providerId, owner);
    }
  }
  const virtualNetworkOf = new Map<ProviderId, ProviderId>();
  for (const link of links) {
    if (link.kind !== NETWORK_KINDS.networkCable) {
      continue;
    }
    const ends = link.endpoints.map((end) => portSwitch.get(end));
    const subnet = ends.find((s) => s?.fields[NETWORK_FIELDS.represents] === KIND.subnet);
    const vnet = ends.find((s) => s?.fields[NETWORK_FIELDS.represents] === KIND.virtualNetwork);
    const subnetId = subnet?.groupEntities?.[0];
    const vnetId = vnet?.groupEntities?.[0];
    if (subnetId !== undefined && vnetId !== undefined) {
      virtualNetworkOf.set(subnetId, vnetId);
    }
  }

  const expected = deriveVirtualSwitches({
    networks: entities.filter((e) => e.kind === NETWORK_KINDS.network),
    interfaces: components.filter((c) => c.kind === NETWORK_KINDS.virtualInterface),
    virtualNetworkOf,
  });
  const [ownEntities, derivedEntities] = split(entities, expected.entities.length);
  const [ownComponents, derivedComponents] = split(components, expected.components.length);
  const [ownLinks, derivedLinks] = split(links, expected.links.length);
  return {
    expected,
    derived: { entities: derivedEntities, components: derivedComponents, links: derivedLinks },
    own: { entities: ownEntities, components: ownComponents, links: ownLinks },
    virtualNetworkOf,
  };
}
