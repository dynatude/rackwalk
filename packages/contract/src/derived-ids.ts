// The provider identifiers of derived items (network-topology design choice 16). Pure, no I/O.
//
// A Cloud_Adapter can derive items from other items that it reads, such as a Virtual_Switch from a
// subnet. Each derived item's provider identifier is `rackwalk-derived:<role>:<source identifier>`.
// No provider identifier and no Topology_Definition identifier takes the prefix, so the keys
// formed from derived identifiers never collide with reported or topology items, and the core
// recognises a derived item without knowing its kind.
import type { ProviderId } from "./keys.js";

export const DERIVED_ID_PREFIX = "rackwalk-derived:";

/** A role: a fixed lowercase word, hyphens allowed, without a colon. */
const ROLE_PATTERN = /^[a-z][a-z-]*$/;

/**
 * `${DERIVED_ID_PREFIX}${role}:${sourceId}`. Because a role holds no colon and the source
 * identifier is the rest, two different (role, source) pairs never give the same identifier.
 * Throws `RangeError` for a role that does not match `/^[a-z][a-z-]*$/`.
 */
export function derivedProviderId(role: string, sourceId: ProviderId): ProviderId {
  if (!ROLE_PATTERN.test(role)) {
    throw new RangeError(`Derived identifier role must match ${ROLE_PATTERN}, got "${role}"`);
  }
  return `${DERIVED_ID_PREFIX}${role}:${sourceId}`;
}

/** Whether a provider identifier is one that `derivedProviderId` builds: whether it has the prefix. */
export function isDerivedProviderId(id: string): boolean {
  return id.startsWith(DERIVED_ID_PREFIX);
}
