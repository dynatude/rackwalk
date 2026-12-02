// The Compute_Extension's Provider_Support for Azure: the VM reader and the VM Operation entries
// (administration design.md, "Compute_Extension Provider_Supports (backend)" and design choices
// 13, 16, and 18; administration Req 2.2 to 2.6, 2.8, 2.10, 2.12, 2.14 to 2.20, 2.23, 2.24).
//
// `readAzureVms` reads through the read client of the Cloud_Connection (Req 2.7): the
// subscription's virtual machines in one `Virtual Machines - List All` call, grouped by location,
// the Resource Health availability statuses, and the sizes of each location that holds a machine.
// Each machine becomes one `RawVm` through `azureRawVm`: its Region is its location, its
// Availability_Zone its zone or one named after the Region (`zoneOrRegion` of
// `@rackwalk/contract`), its Power_State and status come from `power-state.ts` and `status.ts`,
// `canSuspend` holds exactly when hibernation is enabled, its `tags` come from the `tags` of the
// virtual machine resource already read, as `name=value` entries through `tagEntries` of
// `@rackwalk/contract` (hall-polish Req 25.2, 25.4), and it has no Hosting_Association. A machine
// that an Azure VM Operation is moving through its requests reports Pending (Req 2.17).
//
// A failed request rejects the read, and the Production_Adapter classifies the error, a refused
// read included (Req 2.25).
//
// `AZURE_VM_OPERATION_ENTRIES` holds one `ProviderOperationSupport` for each VM Operation of the
// table of Req 2 (design choice 16). vm-operations adds them to `operations` when it declares the
// Operations; until then they are attached nowhere.
// - `run` sends the Operation's ARM requests in order through the client of the
//   `ProviderOperationContext`, which the Production_Adapter builds from the User's Cloud_Identity
//   (Req 2.8). Each request ends when ARM reports it completed or failed, and the next is sent only
//   after the one before completed. `run` returns the Azure async operation id of the first request
//   that gives one (Req 2.12) and reports the Operation `completed`, so Reboot is reported
//   completed when the restart request completes (Req 2.18). A refused or failed request rejects
//   with ARM's error unchanged.
// - When ARM accepts the first request (its 202), `run` calls `context.accepted` with that
//   request's async operation id, so the Operation_Service moves to In_Progress before the
//   completion (vm-operations Req 5.13, design choice 3). Later requests do not call it.
// - Force_Power_Off (power off without guest shutdown, then deallocate) and Suspend (deallocate
//   with hibernation) mark the VM in the pending-transition set from before their first request
//   until their last request ends, successful or not, so the VM reports Pending in between
//   (Req 2.17). The table gives Suspend one request; it is marked as well, so the VM reports
//   Pending until the hibernation ends.
// - Force_Power_Off on a Suspended VM rejects with `SuspendedPowerOffError` and sends nothing
//   (Req 2.16).
// - `checkPermission` reads the caller's permissions at the scope of the VM through `Permissions -
//   List For Resource`, which changes no resource, and decides each request's action from the
//   `actions` and `notActions` of each permission: permitted where one permission grants it and does
//   not exclude it. The answers are combined through `aggregatePermission` (Req 2.10, 2.23). Where
//   ARM gives no list, the answer is Unknown.
//
// `azureVmConsoleLink` builds the Console_Link of a VM (hall-polish Req 19.7, design choice 20)
// from its resource identifier alone, without a provider request: the Azure portal's overview of
// the resource, `https://portal.azure.com/#@/resource<resourceId>/overview`. Each segment of the
// identifier is percent-encoded, so the identifier cannot end the fragment's path early or add a
// query; an identifier that is no virtual machine resource identifier gets none.
import {
  COMPUTE_KINDS,
  type ConsoleLinkTarget,
  type OperationPermission,
  type ProviderId,
  type ProviderOperationContext,
  type ProviderOperationResult,
  type ProviderOperationSupport,
  type ProviderReadContext,
  type RawExtensionItems,
  type RawVm,
} from "@rackwalk/contract";
import { aggregatePermission } from "../production-adapter.js";
import {
  InvalidVmTargetError,
  isSuspended,
  PRODUCTION_VM_OPERATIONS,
  type ProductionVmOperation,
  SuspendedPowerOffError,
} from "../vm-operation-support.js";
import { type AzureClient, azureRawVm, parseVmResourceId } from "./client.js";
import { AZURE_PENDING_TRANSITIONS, type AzurePendingTransitions } from "./pending-transitions.js";

/** The part of `AzureClient` that the VM reader uses. */
export type AzureVmReadClient = Pick<
  AzureClient,
  "listVirtualMachines" | "listAvailabilityStatuses" | "vmSizes" | "isTransitionPending"
>;

/** Reads every virtual machine of the subscription, by location in the order that ARM gives. */
export async function readAzureVms(
  context: ProviderReadContext<AzureVmReadClient>,
): Promise<RawExtensionItems> {
  const { client } = context;
  const [byLocation, availability] = await Promise.all([
    client.listVirtualMachines(),
    client.listAvailabilityStatuses(),
  ]);
  const locations = [...byLocation.keys()];
  // A location's sizes are read only where one of its machines names a size.
  const sizes = await Promise.all(
    locations.map((location) =>
      (byLocation.get(location) ?? []).some((vm) => vm.vmSize !== undefined)
        ? client.vmSizes(location)
        : Promise.resolve(undefined),
    ),
  );
  const entities: RawVm[] = [];
  for (const [index, location] of locations.entries()) {
    const locationSizes = sizes[index];
    for (const vm of byLocation.get(location) ?? []) {
      entities.push(
        azureRawVm({
          vm,
          availability: availability.get(vm.id.toLowerCase()),
          size: vm.vmSize === undefined ? undefined : locationSizes?.get(vm.vmSize.toLowerCase()),
          pending: client.isTransitionPending(vm.id),
        }),
      );
    }
  }
  return { entities };
}

/**
 * The Azure portal's overview of the resource whose ARM identifier is `resourceId`, with each
 * segment percent-encoded, or undefined where the identifier does not start with `/` or holds an
 * empty, `.`, or `..` segment. Pure.
 */
function azurePortalResourceLink(resourceId: string): string | undefined {
  if (!resourceId.startsWith("/")) return undefined;
  const segments = resourceId.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return undefined;
  }
  const path = segments.map((segment) => `/${encodeURIComponent(segment)}`).join("");
  return `https://portal.azure.com/#@/resource${path}/overview`;
}

/**
 * The Console_Link of a VM: the Azure portal's overview of the virtual machine resource
 * (hall-polish Req 19.7, design choice 20), or undefined for any other kind and for an identifier
 * that is no virtual machine resource identifier. Pure.
 */
export function azureVmConsoleLink(target: ConsoleLinkTarget): string | undefined {
  if (target.kind !== COMPUTE_KINDS.vm) return undefined;
  if (parseVmResourceId(target.providerId) === undefined) return undefined;
  return azurePortalResourceLink(target.providerId);
}

// ---------------------------------------------------------------------------------------------
// VM Operations
// ---------------------------------------------------------------------------------------------

/** One ARM virtual machine action: a request of the table of Req 2. */
export type AzureVmAction =
  | { readonly action: "start" }
  | { readonly action: "deallocate"; readonly hibernate: boolean }
  | { readonly action: "powerOff"; readonly skipShutdown: true }
  | { readonly action: "restart" };

/** One permission that ARM grants the caller at a scope, as `Permissions - List For Resource` gives it. */
export interface AzurePermission {
  readonly actions?: readonly string[] | undefined;
  readonly notActions?: readonly string[] | undefined;
}

/**
 * The client of an Azure VM Operation and its permission check, which the Production_Adapter
 * builds from the requesting User's Cloud_Identity, never from the Cloud_Connection's credentials
 * (Req 2.8). A test passes a fake.
 */
export interface AzureOperationClient {
  /**
   * Sends one action on the virtual machine and resolves when ARM reports the request completed,
   * with the Azure async operation id where ARM gives one; rejects with ARM's error where ARM
   * refuses the request or the request fails. Calls `onAccepted` once when ARM accepts the
   * request (its 202), with the Azure async operation id where ARM gives one.
   */
  runVmAction(
    vmId: ProviderId,
    action: AzureVmAction,
    onAccepted?: (operationId: string | undefined) => void,
  ): Promise<{ readonly operationId?: string | undefined }>;
  /** `Permissions - List For Resource` at the scope of the virtual machine. */
  permissionsForResource(vmId: ProviderId): Promise<readonly AzurePermission[]>;
}

const VM_ACTION_PREFIX = "Microsoft.Compute/virtualMachines";

/** The ARM authorization action of each virtual machine action. */
const AUTHORIZATION_ACTION: Readonly<Record<AzureVmAction["action"], string>> = {
  start: `${VM_ACTION_PREFIX}/start/action`,
  deallocate: `${VM_ACTION_PREFIX}/deallocate/action`,
  powerOff: `${VM_ACTION_PREFIX}/powerOff/action`,
  restart: `${VM_ACTION_PREFIX}/restart/action`,
};

/** The ARM requests of each VM Operation, in order, as the table of Req 2 gives them. */
const AZURE_REQUESTS: Readonly<Record<ProductionVmOperation, readonly AzureVmAction[]>> = {
  powerOn: [{ action: "start" }],
  powerOff: [{ action: "deallocate", hibernate: false }],
  forcePowerOff: [
    { action: "powerOff", skipShutdown: true },
    { action: "deallocate", hibernate: false },
  ],
  reboot: [{ action: "restart" }],
  suspend: [{ action: "deallocate", hibernate: true }],
  resume: [{ action: "start" }],
};

/** The Operations whose VM reports Pending until their last request ends (Req 2.17). */
const MARKED: ReadonlySet<ProductionVmOperation> = new Set(["forcePowerOff", "suspend"]);

/** Whether an ARM action pattern, with `*` wildcards, matches the action, without case. */
function actionMatches(pattern: string, action: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "i").test(action);
}

/**
 * Whether the permissions grant the action: one permission matches it in `actions` and not in its
 * own `notActions`, as ARM evaluates the permissions of a role (Req 2.23).
 */
export function azureGrants(permissions: readonly AzurePermission[], action: string): boolean {
  return permissions.some(
    (permission) =>
      (permission.actions ?? []).some((pattern) => actionMatches(pattern, action)) &&
      !(permission.notActions ?? []).some((pattern) => actionMatches(pattern, action)),
  );
}

function azureEntry(
  operation: ProductionVmOperation,
  pending: AzurePendingTransitions,
): ProviderOperationSupport<AzureOperationClient> {
  const requests = AZURE_REQUESTS[operation];
  return {
    operation: PRODUCTION_VM_OPERATIONS[operation],
    async run({ client, target, accepted }: ProviderOperationContext<AzureOperationClient>) {
      if (parseVmResourceId(target.providerId) === undefined) {
        throw new InvalidVmTargetError("Azure");
      }
      if (operation === "forcePowerOff" && isSuspended(target.fields)) {
        throw new SuspendedPowerOffError();
      }
      const marked = MARKED.has(operation);
      if (marked) {
        pending.begin(target.providerId);
      }
      let requestId: string | undefined;
      try {
        for (const [index, request] of requests.entries()) {
          // Only the 202 of the first request is the acknowledgement (design choice 3).
          let acknowledged = false;
          const onAccepted =
            index === 0 && accepted !== undefined
              ? (id: string | undefined) => {
                  if (acknowledged) return;
                  acknowledged = true;
                  accepted(id === "" ? undefined : id);
                }
              : undefined;
          const { operationId } = await client.runVmAction(target.providerId, request, onAccepted);
          if (requestId === undefined && operationId !== undefined && operationId !== "") {
            requestId = operationId;
          }
        }
      } finally {
        if (marked) {
          pending.end(target.providerId);
        }
      }
      const result: ProviderOperationResult = { completion: "completed" };
      if (requestId !== undefined) {
        result.requestId = requestId;
      }
      return result;
    },
    async checkPermission({ client, target }: ProviderOperationContext<AzureOperationClient>) {
      if (parseVmResourceId(target.providerId) === undefined) {
        return "Unknown";
      }
      let permissions: readonly AzurePermission[];
      try {
        permissions = await client.permissionsForResource(target.providerId);
      } catch {
        // ARM gave no answer, so neither permitted nor refused (Req 2.10).
        return "Unknown";
      }
      return aggregatePermission(
        requests.map(
          (request): OperationPermission =>
            azureGrants(permissions, AUTHORIZATION_ACTION[request.action])
              ? "Permitted"
              : "Refused",
        ),
      );
    },
  };
}

/**
 * The Azure entries of the six VM Operations, Power_On to Resume, over a pending-transition set
 * (design choice 16). Tests pass their own set; the shared one is the default.
 */
export function azureVmOperationEntries(
  pending: AzurePendingTransitions = AZURE_PENDING_TRANSITIONS,
): readonly ProviderOperationSupport<AzureOperationClient>[] {
  return Object.freeze(
    (Object.keys(AZURE_REQUESTS) as ProductionVmOperation[]).map((operation) =>
      azureEntry(operation, pending),
    ),
  );
}

/**
 * The Azure entries over the shared pending-transition set, which `AzureClient` and so
 * `readAzureVms` read. vm-operations adds them to the Azure Provider_Support's `operations` when it
 * declares the Operations.
 */
export const AZURE_VM_OPERATION_ENTRIES: readonly ProviderOperationSupport<AzureOperationClient>[] =
  azureVmOperationEntries();
