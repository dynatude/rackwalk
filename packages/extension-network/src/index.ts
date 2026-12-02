// The export list of @rackwalk/extension-network: the Network_Extension module, the constants of
// its declaration, the address forms of its readers and generator, and its Provider_Supports
// (Req 1.1, 5.1, 11.1, 13.2).
import type { ExtensionModule } from "@rackwalk/contract";
import { NETWORK_DECLARATION } from "./declaration.js";
import { NETWORK_CONDITIONS } from "./health.js";
import { AWS_NETWORK_SUPPORT } from "./provider/aws.js";
import { AZURE_NETWORK_SUPPORT } from "./provider/azure.js";
import { NETWORK_SIMULATION } from "./simulation.js";

export { canonicalIp, canonicalMac } from "./addresses.js";
export {
  FAULT_SPEED_MBPS,
  NETWORK_COUNTS,
  NETWORK_DECLARATION,
  NETWORK_EXTENSION_NAME,
  NETWORK_FEATURES,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_OPERATIONS,
  NETWORK_SETTINGS,
  NETWORK_SIGNALS,
  NETWORK_VIEW_LAYER,
  PORT_ERROR_THRESHOLD,
} from "./declaration.js";
export { NETWORK_CONDITIONS, type NetworkConditionName } from "./health.js";
export { AWS_NETWORK_SUPPORT } from "./provider/aws.js";
export { AZURE_NETWORK_SUPPORT } from "./provider/azure.js";
export {
  HOST_CABLE_SPEEDS_MBPS,
  NETWORK_SIMULATION,
  UPLINK_CABLE_SPEEDS_MBPS,
} from "./simulation.js";
export {
  accessPortProviderId,
  accessPortValues,
  type DerivedNetworkItems,
  deriveVirtualSwitches,
  type PortValues,
  UPLINK_PORT_VALUES,
  type VirtualSwitchSource,
  virtualNetworksOf,
} from "./virtual-switches.js";

/**
 * The Network_Extension module, compiled into the Rackwalk build (Req 1.1, 13.2). Its simulation
 * definition lets the Simulated_Adapter generate the network data (Req 11.1). Each
 * Provider_Support covers `network-interfaces` through its reader's kinds and
 * `interface-operations` through its Connect_Interface and Disconnect_Interface entries, and
 * neither covers `network-cabling`, because neither provider reports cabling (Req 5.1, 5.8, 5.15,
 * 5.16, 5.17, 8.12).
 */
export const networkExtension: ExtensionModule = {
  declaration: NETWORK_DECLARATION,
  conditions: NETWORK_CONDITIONS,
  simulation: NETWORK_SIMULATION,
  providerSupports: {
    aws: AWS_NETWORK_SUPPORT,
    azure: AZURE_NETWORK_SUPPORT,
  },
};
