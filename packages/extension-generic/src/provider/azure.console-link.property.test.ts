// Property 19 of the generic-resources design: a Storage_Resource gets the Console_Link of the same
// resource as a Generic_Resource, and every other kind gets none.
import type { KindName } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { GENERIC_KINDS } from "../declaration.js";
import { azureGenericConsoleLink } from "./azure.js";

/** One identifier segment: mostly ARM-like text, sometimes with characters that need encoding. */
const segment = fc.oneof(
  fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/),
  fc.string({ minLength: 1, maxLength: 12 }),
);

/** ARM-shaped identifiers, plus some malformed ones (no leading `/`, empty or dot segments). */
const armId = fc.oneof(
  fc
    .record({
      subscription: fc.uuid(),
      group: segment,
      namespace: fc.constantFrom(
        "Microsoft.Compute",
        "Microsoft.Storage",
        "Microsoft.Network",
        "Microsoft.Sql",
      ),
      type: segment,
      name: segment,
    })
    .map(
      (r) =>
        `/subscriptions/${r.subscription}/resourceGroups/${r.group}/providers/${r.namespace}/${r.type}/${r.name}`,
    ),
  fc.array(segment, { minLength: 1, maxLength: 6 }).map((parts) => `/${parts.join("/")}`),
  fc.string({ maxLength: 40 }),
);

const region = fc.constantFrom("westeurope", "eastus", "northeurope", "global", "japaneast");

const genericKinds = new Set<string>([GENERIC_KINDS.resource, GENERIC_KINDS.storageResource]);

/** Other kind names: the Generic_Extension's other kinds and arbitrary names. */
const otherKind = fc
  .oneof(
    fc.constantFrom<string>(
      GENERIC_KINDS.equipment,
      GENERIC_KINDS.storageEquipment,
      GENERIC_KINDS.rack,
      GENERIC_KINDS.storageRack,
      "Host",
      "VM",
      "Switch",
    ),
    fc.string({ maxLength: 20 }),
  )
  .filter((name) => !genericKinds.has(name))
  .map((name) => name as KindName);

describe("Property 19: A Storage_Resource gets the Console_Link of the same resource as a Generic_Resource", () => {
  // **Validates: Requirements 4.13**
  it("gives a Storage_Resource the Generic_Resource's result and other kinds none", () => {
    fc.assert(
      fc.property(armId, region, otherKind, (providerId, regionName, other) => {
        const target = { providerId, region: regionName };
        const generic = azureGenericConsoleLink({ ...target, kind: GENERIC_KINDS.resource });
        const storage = azureGenericConsoleLink({ ...target, kind: GENERIC_KINDS.storageResource });
        expect(storage).toBe(generic);
        expect(azureGenericConsoleLink({ ...target, kind: other })).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  it("builds a link for every well-formed ARM identifier of either kind", () => {
    fc.assert(
      fc.property(
        fc.array(
          segment.filter((s) => s !== "." && s !== ".." && !s.includes("/")),
          {
            minLength: 1,
            maxLength: 8,
          },
        ),
        region,
        (parts, regionName) => {
          const providerId = `/${parts.join("/")}`;
          const link = azureGenericConsoleLink({
            kind: GENERIC_KINDS.storageResource,
            providerId,
            region: regionName,
          });
          expect(link).toBe(
            `https://portal.azure.com/#@/resource${parts.map((p) => `/${encodeURIComponent(p)}`).join("")}/overview`,
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
