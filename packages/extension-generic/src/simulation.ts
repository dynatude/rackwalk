// The simulation generator of the Generic_Extension (design.md, "The simulation definition" and
// design choice 13).
//
// The generator is deterministic and draws nothing from `input.random`, so the same inputs give the
// same resources (hall-model Req 1.6). It splits the resources by type (design choice 25): resources
// of a Storage_Type become Storage_Resource entities, and the rest are fallback-kind resources, which
// the Simulated_Adapter passes through the fallback-kind classifier with the excluded types.
import {
  type HealthStatus,
  type RawExtensionItems,
  type RawFallbackResource,
  type RawHealthSignal,
  type SimulationGenerator,
  type SimulationInput,
  STATUS_SIGNAL,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import { GENERIC_COUNTS, GENERIC_DECLARATION, GENERIC_FIELDS } from "./declaration.js";
import { splitStorage } from "./storage.js";

/** The provider types that the simulation gives its resources, in turn by index (Req 6.3). */
export const PROVIDER_TYPES = [
  "disk",
  "database",
  "load balancer",
  "storage bucket",
  "queue",
] as const;

const OK: HealthStatus = "ok";

/** The value of one declared count: as given, else the declared default, else 0. */
function countValue(counts: SimulationInput["counts"], name: string): number {
  const given = counts[name];
  if (given !== undefined) {
    return given;
  }
  const declared = GENERIC_DECLARATION.simulation?.counts.find((count) => count.name === name);
  return declared?.default ?? 0;
}

/** Whether resource `i` of a Data_Hall reports no status, for the percentage `p` (design choice 13). */
function withoutStatus(i: number, p: number): boolean {
  return Math.floor(((i + 1) * p) / 100) > Math.floor((i * p) / 100);
}

/** The resource with index `i` of the Data_Hall of `region`, in the zone given or without one. */
function resourceAt(
  region: string,
  availabilityZone: string,
  i: number,
  percentWithoutStatus: number,
): RawFallbackResource {
  const providerType = PROVIDER_TYPES[i % PROVIDER_TYPES.length] ?? PROVIDER_TYPES[0];
  const healthSignals: RawHealthSignal[] = withoutStatus(i, percentWithoutStatus)
    ? []
    : [{ name: STATUS_SIGNAL, value: OK }];
  return {
    providerId: `sim:generic:${region}:${i}`,
    providerType,
    name: `${region}-${providerType.replaceAll(" ", "-")}-${i + 1}`,
    region,
    availabilityZone,
    healthSignals,
    fields: {
      [GENERIC_FIELDS.providerType]: providerType,
      [GENERIC_FIELDS.tags]: ["simulated=true"],
    },
  };
}

/**
 * Builds the resources of design choice 13 and splits them by type (design choice 25): resources of
 * a Storage_Type, such as `disk` and `storage bucket`, become Storage_Resource entities with their
 * identifiers, names, fields, and statuses unchanged; every other resource stays a fallback-kind
 * resource. `input.isLeftOut` leaves out Storage_Resources of excluded types (Req 6.8, 10.4).
 */
export function generateGenericItems(
  input: SimulationInput,
  storageTypes: readonly string[] = STORAGE_TYPES,
): RawExtensionItems {
  const resources = buildResources(input);
  return splitStorage(
    resources,
    input.isLeftOut === undefined ? { storageTypes } : { storageTypes, isLeftOut: input.isLeftOut },
  );
}

/** The resources of design choice 13, of every provider type, before the split. */
function buildResources({ compute, counts }: SimulationInput): RawFallbackResource[] {
  const perZone = countValue(counts, GENERIC_COUNTS.resourcesPerAvailabilityZone);
  const withoutZone = countValue(counts, GENERIC_COUNTS.resourcesPerDataHallWithoutZone);
  const percent = countValue(counts, GENERIC_COUNTS.percentWithoutStatus);

  const resources: RawFallbackResource[] = [];
  for (const { name: region } of compute.regions) {
    let i = 0;
    for (const zone of compute.availabilityZones) {
      if (zone.region !== region) {
        continue;
      }
      for (let n = 0; n < perZone; n += 1) {
        resources.push(resourceAt(region, zone.name, i, percent));
        i += 1;
      }
    }
    for (let n = 0; n < withoutZone; n += 1) {
      resources.push(resourceAt(region, "none", i, percent));
      i += 1;
    }
  }
  return resources;
}

/** The simulation generator of the Generic_Extension. */
export const GENERIC_SIMULATION: SimulationGenerator = {
  generate(input) {
    return generateGenericItems(input);
  },
  operationChanges: [],
};
