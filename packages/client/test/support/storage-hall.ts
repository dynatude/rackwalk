// A Data_Hall that holds Storage_Resources beside Generic_Resources, for the unit tests of the
// kind-free storage labels (generic-resources tasks.md, task 15.6; Requirement 12, criteria 4 to
// 7). The client holds no kind of its own, so the kinds and fields are written here as the
// Generic_Extension's public declaration names them.
import type {
  EntityKey,
  ExtensionDeclarationPublic,
  KindName,
  LayoutAndState,
} from "@rackwalk/contract";
import { fixedHallResponse } from "./fixed-hall.js";

const kind = (name: string) => name as KindName;

/** The kinds of the Generic_Extension, by the names that its declaration gives them. */
export const STORAGE_HALL_KINDS = {
  resource: kind("Generic_Resource"),
  equipment: kind("Generic_Equipment"),
  rack: kind("Generic_Rack"),
  storageResource: kind("Storage_Resource"),
  storageEquipment: kind("Storage_Equipment"),
  storageRack: kind("Storage_Rack"),
} as const;

const FIELDS: ExtensionDeclarationPublic["entityKinds"][number]["fields"] = [
  { name: "providerType", label: "Provider type", forDisplay: true, searchField: true },
  { name: "tags", label: "Tags", searchField: true },
];

/** The public declaration of the Generic_Extension, with its Storage kinds. */
export const GENERIC_PUBLIC_DECLARATION: ExtensionDeclarationPublic = {
  name: "Generic",
  entityKinds: [
    { name: STORAGE_HALL_KINDS.resource, fields: FIELDS, features: [] },
    { name: STORAGE_HALL_KINDS.storageResource, fields: FIELDS, features: [] },
  ],
  equipmentKinds: [
    { name: STORAGE_HALL_KINDS.equipment, height: 1, appearanceId: "generic-unit" },
    { name: STORAGE_HALL_KINDS.storageEquipment, height: 1, appearanceId: "generic-storage-unit" },
  ],
  rackKinds: [
    { name: STORAGE_HALL_KINDS.rack, overviewAppearanceId: "generic-rack" },
    { name: STORAGE_HALL_KINDS.storageRack, overviewAppearanceId: "generic-storage-rack" },
  ],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [],
  operations: [],
};

/** A Generic_Resource (a snapshot) and two Storage_Resources (a volume and a bucket). */
export const SNAPSHOT = "c1:snap-1" as EntityKey;
export const VOLUME = "c1:vol-1" as EntityKey;
export const BUCKET = "c1:bucket-1" as EntityKey;

/** The provider types of the three resources. */
export const STORAGE_HALL_TYPES = {
  snapshot: "ec2:snapshot",
  volume: "ec2:volume",
  bucket: "s3:bucket",
} as const;

/** The Rack identifiers. */
export const GENERIC_RACK_ID = "rack-generic";
export const STORAGE_RACK_ID = "rack-storage";

/**
 * One Row with a Generic_Rack holding the snapshot and a Storage_Rack holding the volume and the
 * bucket. The snapshot is Healthy, the volume Critical, and the bucket has no Health_State.
 */
export function storageHallResponse(): LayoutAndState {
  const response = fixedHallResponse([
    {
      id: "row-1",
      racks: [
        {
          id: GENERIC_RACK_ID,
          position: 1,
          slotCount: 40,
          rackKind: STORAGE_HALL_KINDS.rack,
          equipmentKind: STORAGE_HALL_KINDS.equipment,
          entityKind: STORAGE_HALL_KINDS.resource,
          placements: [[SNAPSHOT, 1, 1]],
          fields: { [SNAPSHOT]: { providerType: STORAGE_HALL_TYPES.snapshot, tags: ["backup"] } },
        },
        {
          id: STORAGE_RACK_ID,
          position: 2,
          slotCount: 40,
          rackKind: STORAGE_HALL_KINDS.storageRack,
          equipmentKind: STORAGE_HALL_KINDS.storageEquipment,
          entityKind: STORAGE_HALL_KINDS.storageResource,
          placements: [
            [VOLUME, 1, 1],
            [BUCKET, 2, 1],
          ],
          fields: {
            [VOLUME]: { providerType: STORAGE_HALL_TYPES.volume, tags: ["prod", "db"] },
            [BUCKET]: { providerType: STORAGE_HALL_TYPES.bucket, tags: ["backup"] },
          },
        },
      ],
    },
  ]);
  response.health.equipment[SNAPSHOT] = { state: "Healthy" };
  response.health.equipment[VOLUME] = { state: "Critical", reason: { inputs: [] } };
  return response;
}
