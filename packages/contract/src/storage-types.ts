// The Storage_Types of the Generic_Extension (generic-resources Requirement 10, criteria 1 and 3).

/**
 * The provider types whose resources are Storage_Resources (generic-resources Requirement 10,
 * criterion 1), in the order of design choice 17. The list is no field of `ExtensionDeclaration`.
 * Types are compared without regard to letter case (Requirement 10, criterion 3).
 */
export const STORAGE_TYPES = [
  "s3:bucket",
  "ec2:volume",
  "elasticfilesystem:file-system",
  "fsx:file-system",
  "Microsoft.Storage/storageAccounts",
  "Microsoft.Compute/disks",
  "Microsoft.NetApp/netAppAccounts",
  "disk",
  "storage bucket",
] as const;

const DEFAULT_STORAGE_TYPE_KEYS: ReadonlySet<string> = new Set(
  STORAGE_TYPES.map((type) => type.toLowerCase()),
);

/**
 * Whether `providerType` is a Storage_Type (generic-resources Requirement 10, criteria 1 and 3):
 * the `toLowerCase()` form of the type equals that of an entry of `storageTypes`, the same
 * comparison as `typeKey` in the client's `resource-categories.ts`.
 *
 * Production code uses the default list. The `storageTypes` parameter exists so that properties
 * can vary the list.
 */
export function isStorageType(
  providerType: string,
  storageTypes: readonly string[] = STORAGE_TYPES,
): boolean {
  const key = providerType.toLowerCase();
  if (storageTypes === STORAGE_TYPES) return DEFAULT_STORAGE_TYPE_KEYS.has(key);
  return storageTypes.some((type) => type.toLowerCase() === key);
}
