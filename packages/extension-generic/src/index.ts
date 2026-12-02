// The export list of @rackwalk/extension-generic: the Generic_Extension module and the constants
// of its declaration (Req 1.1, 4.1, 4.5, 6.1, 8.3).
import type { ExtensionModule } from "@rackwalk/contract";
import { GENERIC_DECLARATION } from "./declaration.js";
import { GENERIC_CONDITIONS } from "./health.js";
import { AWS_GENERIC_SUPPORT } from "./provider/aws.js";
import { AZURE_GENERIC_SUPPORT } from "./provider/azure.js";
import { GENERIC_SIMULATION } from "./simulation.js";

export {
  GENERIC_COUNTS,
  GENERIC_DECLARATION,
  GENERIC_EXTENSION_NAME,
  GENERIC_FEATURE,
  GENERIC_FIELDS,
  GENERIC_KINDS,
} from "./declaration.js";
export { GENERIC_CONDITIONS } from "./health.js";
export { AWS_GENERIC_SUPPORT } from "./provider/aws.js";
export { AZURE_GENERIC_SUPPORT, AZURE_ZONES_UNAVAILABLE_PROBLEM } from "./provider/azure.js";
export { GENERIC_SIMULATION, generateGenericItems, PROVIDER_TYPES } from "./simulation.js";
export { type StorageSplitOptions, splitStorage } from "./storage.js";

/**
 * The Generic_Extension module, compiled into the Rackwalk build. Each Provider_Support covers the
 * `generic-resources` feature through the Generic_Resource kind of its reader (Req 4.1, 4.5).
 */
export const genericExtension: ExtensionModule = {
  declaration: GENERIC_DECLARATION,
  conditions: GENERIC_CONDITIONS,
  simulation: GENERIC_SIMULATION,
  providerSupports: {
    aws: AWS_GENERIC_SUPPORT,
    azure: AZURE_GENERIC_SUPPORT,
  },
};
