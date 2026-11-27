// The checks of Property 34, hall-data reference consistency (design.md, "Correctness
// properties"; Req 8.2, 8.3, 8.4, 8.5, 8.6, 8.19, 8.20, 8.21, 8.22), shared by the property test
// (`src/hall-data/hall-data-service.consistency.property.test.ts`) and the end-to-end integration
// test (`src/backend.integration.test.ts`).
//
// For a Data_Hall of a WorldState's Layout, `checkHallResponse` checks a Layout-and-state response
// of the Data_Hall against the state: every clause of the property, plus that the Layout part is
// the state's Layout of the Data_Hall; that the entities, Components, and Links are exactly those
// of the Inventory that lie in the Data_Hall, each as the wire carries it (without
// `pairAssociations`); that `associations` is exactly the set of pair relationships of the state
// with both ends held and an end in the Data_Hall, each once, in code-unit order of their
// identities, and names every Equipment item by its entity's key; that memberships travel only as
// each member's `groupEntities`, never as an `associations` entry; that every Health_State is the
// state's; and that the Capability_Set and the Cloud_Connection_Status are the state's.
//
// The response is the one that `layoutAndStateOf` assembles (`checkHall`) or one parsed from the
// HTTP body that the backend serves (the integration test); the checks compare with `toEqual`, so
// they hold for both.
import {
  type AssociationRel,
  COMPUTE_KINDS,
  type Component,
  type DataHall,
  type Entity,
  type EntityKey,
  type ItemKey,
  isHost,
  isVm,
  type KindName,
  type LayoutAndState,
  type Link,
} from "@rackwalk/contract";
import { expect } from "vitest";
import { dataHallId } from "../../src/core/keys.js";
import type { ExtensionRegistry } from "../../src/extensions/registry.js";
import { dataHallSummaries, layoutAndStateOf } from "../../src/hall-data/hall-data-service.js";
import { toWireComponent, toWireEntity } from "../../src/sync/diff.js";
import type { WorldState } from "../../src/sync/world-state.js";

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedKeys<K extends string>(keys: Iterable<K>): K[] {
  return [...keys].sort(compareCodeUnits);
}

/** The identity of a relationship, as `diff` orders them: Association_Kind, holder, other end. */
function relId({ associationKind, keys }: AssociationRel): string {
  return JSON.stringify([associationKind, keys[0], keys[1]]);
}

/** The Inventory of a state, indexed. */
export interface StateIndex {
  readonly entities: ReadonlyMap<EntityKey, Entity>;
  readonly components: ReadonlyMap<ItemKey, Component>;
  readonly links: ReadonlyMap<ItemKey, Link>;
  /** Every entity, Component, and Link key that the state holds. */
  readonly held: ReadonlySet<ItemKey>;
}

export function indexState(state: WorldState): StateIndex {
  const entities = new Map(state.inventory.entities.map((item) => [item.key, item] as const));
  const components = new Map<ItemKey, Component>(
    state.inventory.components.map((item) => [item.key, item] as const),
  );
  const links = new Map<ItemKey, Link>(state.inventory.links.map((item) => [item.key, item]));
  const held = new Set<ItemKey>([...entities.keys(), ...components.keys(), ...links.keys()]);
  return { entities, components, links, held };
}

/** The entities, Components, and Links of the Inventory that lie in the Data_Hall. */
function itemsOfHall(
  state: WorldState,
  hall: DataHall,
): { entities: Entity[]; components: Component[]; links: Link[] } {
  const entities = state.inventory.entities.filter(
    (entity) => dataHallId(state.connectionId, entity.region) === hall.id,
  );
  const entityKeys = new Set<ItemKey>(entities.map(({ key }) => key));
  const components = state.inventory.components.filter((component) =>
    entityKeys.has(component.entityKey),
  );
  const componentKeys = new Set<ItemKey>(components.map(({ key }) => key));
  const links = state.inventory.links.filter((link) => componentKeys.has(link.endpoints[0]));
  return { entities, components, links };
}

/**
 * Every pair relationship that the holders of the state hold, with both ends held and an end
 * among the keys (Req 8.21).
 */
function expectedRelationships(index: StateIndex, inHall: ReadonlySet<ItemKey>): string[] {
  const result = new Set<string>();
  for (const holder of [...index.entities.values(), ...index.components.values()]) {
    for (const [kind, otherEnds] of Object.entries(holder.pairAssociations ?? {})) {
      for (const otherEnd of otherEnds) {
        if (
          index.held.has(holder.key) &&
          index.held.has(otherEnd) &&
          (inHall.has(holder.key) || inHall.has(otherEnd))
        ) {
          result.add(relId({ associationKind: kind as KindName, keys: [holder.key, otherEnd] }));
        }
      }
    }
  }
  return sortedKeys(result);
}

function isPairKind(registry: ExtensionRegistry, name: KindName): boolean {
  const kind = registry.kind(name);
  return kind?.category === "association" && !kind.membership;
}

/** Every placement of the Data_Hall, Row by Row and Rack by Rack. */
export function placementsOf(hall: Pick<DataHall, "rows">) {
  return hall.rows.flatMap((row) => row.racks.flatMap((rack) => rack.placements));
}

/** Checks a Layout-and-state response of a Data_Hall of the state's Layout (file header). */
export function checkHallResponse(
  state: WorldState,
  index: StateIndex,
  hall: DataHall,
  response: LayoutAndState,
): void {
  const registry = state.settings.registry;

  // The Layout part is the state's Layout of the Data_Hall (Req 8.2).
  expect(response.dataHall).toEqual(hall);

  // The records are exactly those of the Data_Hall, as the wire carries them (Req 8.3, 8.4,
  // 8.19, 8.20, 8.22).
  const expected = itemsOfHall(state, hall);
  const byKey = <T extends { key: ItemKey }>(items: readonly T[]) =>
    [...items].sort((a, b) => compareCodeUnits(a.key, b.key));
  expect(response.entities).toEqual(byKey(expected.entities).map(toWireEntity));
  expect(response.components).toEqual(byKey(expected.components).map(toWireComponent));
  expect(response.links).toEqual(byKey(expected.links));
  for (const record of [...response.entities, ...response.components]) {
    expect(record).not.toHaveProperty("pairAssociations");
  }

  const entityKeys = new Set<ItemKey>(response.entities.map(({ key }) => key));
  const componentKeys = new Set<ItemKey>(response.components.map(({ key }) => key));
  const linkKeys = new Set<ItemKey>(response.links.map(({ key }) => key));
  const inHall = new Set<ItemKey>([...entityKeys, ...componentKeys, ...linkKeys]);

  // Every placement's entity is present in the Data_Hall, once, and of a kind whose Equipment_Kind
  // the placement gives (Req 8.2).
  const placements = placementsOf(response.dataHall);
  const placed = new Set<ItemKey>();
  for (const placement of placements) {
    expect(entityKeys.has(placement.entityKey), placement.entityKey).toBe(true);
    expect(placed.has(placement.entityKey), placement.entityKey).toBe(false);
    placed.add(placement.entityKey);
    const entity = index.entities.get(placement.entityKey);
    const kind = entity === undefined ? undefined : registry.kind(entity.kind);
    expect(kind?.category === "entity" ? kind.equipmentKind : undefined).toBe(
      placement.equipmentKind,
    );
  }

  // Every Component's entity resolves in the Data_Hall (Req 8.19), and every Link's two Components
  // are Components of the Data_Hall (Req 8.20).
  for (const component of response.components) {
    expect(entityKeys.has(component.entityKey), component.key).toBe(true);
  }
  for (const link of response.links) {
    expect(componentKeys.has(link.endpoints[0]), link.key).toBe(true);
    expect(componentKeys.has(link.endpoints[1]), link.key).toBe(true);
  }

  // `associations` (Req 8.3, 8.21; Req 9.21): pair relationships of the state only, each with both
  // ends held and an end in the Data_Hall, each once and in order; memberships never.
  const ids = response.associations.map(relId);
  expect(ids).toEqual(expectedRelationships(index, inHall));
  for (const rel of response.associations) {
    const [holder, otherEnd] = rel.keys;
    expect(isPairKind(registry, rel.associationKind), rel.associationKind).toBe(true);
    // Both ends resolve to an entity, Component, or Link of the state, so an Equipment item is
    // named by the key of its entity.
    expect(index.held.has(holder), holder).toBe(true);
    expect(index.held.has(otherEnd), otherEnd).toBe(true);
    expect(inHall.has(holder) || inHall.has(otherEnd), relId(rel)).toBe(true);
    const holderItem = index.entities.get(holder as EntityKey) ?? index.components.get(holder);
    expect(holderItem?.pairAssociations?.[rel.associationKind] ?? []).toContain(otherEnd);
  }

  // Every VM holds at most one Hosting_Association entry, whose other end is a Host (Req 8.3).
  const hostOf = new Map<ItemKey, ItemKey>();
  for (const rel of response.associations) {
    if (rel.associationKind !== COMPUTE_KINDS.hostingAssociation) {
      continue;
    }
    const [vmKey, hostKey] = rel.keys;
    const vmEntity = index.entities.get(vmKey as EntityKey);
    const hostEntity = index.entities.get(hostKey as EntityKey);
    expect(vmEntity !== undefined && isVm(vmEntity), vmKey).toBe(true);
    expect(hostEntity !== undefined && isHost(hostEntity), hostKey).toBe(true);
    expect(hostOf.has(vmKey), vmKey).toBe(false);
    hostOf.set(vmKey, hostKey);
  }

  // Every Data_Hall, Row, Rack, Equipment item, entity, Component, and Link carries its
  // Health_State, the state's (Req 8.5).
  const { health } = state;
  expect(health.dataHalls.has(hall.id), hall.id).toBe(true);
  expect(response.health.dataHall).toEqual(health.dataHalls.get(hall.id));
  const rowIds = hall.rows.map(({ id }) => id);
  const rackIds = hall.rows.flatMap((row) => row.racks.map(({ id }) => id));
  expect(Object.keys(response.health.rows)).toEqual(rowIds);
  expect(Object.keys(response.health.racks)).toEqual(rackIds);
  expect(sortedKeys(Object.keys(response.health.equipment))).toEqual(sortedKeys(placed));
  expect(sortedKeys(Object.keys(response.health.items))).toEqual(sortedKeys(inHall));
  for (const id of rowIds) {
    expect(response.health.rows[id]).toEqual(health.rows.get(id));
  }
  for (const id of rackIds) {
    expect(response.health.racks[id]).toEqual(health.racks.get(id));
  }
  for (const key of placed) {
    expect(response.health.equipment[key as EntityKey]).toEqual(
      health.equipment.get(key as EntityKey),
    );
  }
  for (const key of inHall) {
    expect(response.health.items[key]).toEqual(health.items.get(key));
  }

  // The Capability_Set and the Cloud_Connection_Status of the Cloud_Connection (Req 8.6).
  expect(response.capabilitySet).toEqual(state.capabilitySet);
  expect(response.connectionStatus).toEqual(state.connectionStatus);
}

/** Assembles the Layout and state of a Data_Hall of the state's Layout, checks it, and gives it. */
export function checkHall(state: WorldState, index: StateIndex, hall: DataHall): LayoutAndState {
  const response = layoutAndStateOf(state, hall.id);
  expect(response, hall.id).toBeDefined();
  if (response === undefined) {
    throw new Error("unreachable");
  }
  checkHallResponse(state, index, hall, response);
  return response;
}

/**
 * Checks the response of every Data_Hall of the state's Layout, that each item of the Inventory
 * lies in exactly one Data_Hall, that an identifier of no Data_Hall gives no response, and that the
 * Data_Hall list holds each Data_Hall of the Layout once.
 */
export function checkState(state: WorldState): void {
  const index = indexState(state);
  const served = new Set<ItemKey>();
  for (const hall of state.layout.dataHalls) {
    const response = checkHall(state, index, hall);
    for (const item of [...response.entities, ...response.components, ...response.links]) {
      // Each item lies in one Data_Hall.
      expect(served.has(item.key), item.key).toBe(false);
      served.add(item.key);
    }
  }
  // Every item of the Inventory lies in a Data_Hall of the Layout.
  expect(sortedKeys(served)).toEqual(sortedKeys(index.held));
  // An identifier of no Data_Hall of the state gives no response.
  expect(layoutAndStateOf(state, dataHallId(state.connectionId, "\u0000no-region"))).toBe(
    undefined,
  );
  // The Data_Hall list holds each Data_Hall of the Layout once.
  expect(dataHallSummaries([state]).map(({ id }) => id)).toEqual(
    sortedKeys(state.layout.dataHalls.map(({ id }) => id)),
  );
}
