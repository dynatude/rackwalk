// A Data_Hall with Operations for the client DOM tests of vm-operations (tasks.md, task 9.13): a
// Running VM with a rear Virtual_Interface, a Stopped VM, and a Host, the Compute Operations
// Power_On, Power_Off, Reboot, and Enter_Maintenance, and one Extension Operation on the
// Virtual_Interface. Every feature of the Operations is in the Capability_Set.
import { type Signal, signal } from "@preact/signals";
import {
  type CloudIdentityStatus,
  COMPUTE_FEATURE_IDS,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ComponentKey,
  type DataHallListResponse,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type KindName,
  type LayoutAndState,
  OPERATION_ROUTES,
  OPERATION_UPDATE_MESSAGE_TYPE,
  type OperationId,
  type OperationName,
  type OperationPublic,
  type OperationRequestBody,
  type OperationUpdateMessage,
  type SessionOperation,
} from "@rackwalk/contract";
import type { AppStore } from "../../src/app/store.js";
import type { OperationsFetch } from "../../src/operations/operations-api.js";
import {
  createOperationsController,
  type OperationsController,
} from "../../src/operations/operations-controller.js";
import { COMPUTE_PUBLIC_DECLARATION } from "./arb/declarations.js";
import { fixedComponent, fixedHallResponse } from "./fixed-hall.js";
import { LAB, LAB_HALL, overlayListResponse, storeHarness } from "./overlay-dom.js";
import { receiveHall, receiveList } from "./store-feed.js";

const op = (name: string) => name as OperationName;

/** The Running VM, with the Virtual_Interface `VIF` on its Rear_Panel. */
export const VM_RUN = "c1:vm-run" as EntityKey;
/** The Stopped VM. */
export const VM_STOP = "c1:vm-stop" as EntityKey;
export const HOST = "c1:host-1" as EntityKey;
export const VIF = "c1:vif-1" as ComponentKey;
export const VIF_KIND = "Virtual_Interface" as KindName;
export const NET_FEATURE = "network-interfaces" as FeatureId;

export const POWER_ON: OperationPublic = {
  name: op("Power_On"),
  targetKind: COMPUTE_KINDS.vm,
  validity: { stateField: "powerState", validFrom: ["Stopped"], expectedResult: "Running" },
  pendingValue: "Pending",
  feature: COMPUTE_FEATURES.powerOn,
  disruptive: false,
};

export const POWER_OFF: OperationPublic = {
  name: op("Power_Off"),
  targetKind: COMPUTE_KINDS.vm,
  validity: { stateField: "powerState", validFrom: ["Running"], expectedResult: "Stopped" },
  pendingValue: "Pending",
  feature: COMPUTE_FEATURES.powerOff,
  disruptive: true,
  requiresTypedName: false,
  impactStatement: "The guest operating system shuts down and every workload on the VM stops.",
};

export const REBOOT: OperationPublic = {
  name: op("Reboot"),
  targetKind: COMPUTE_KINDS.vm,
  validity: { stateField: "powerState", validFrom: ["Running"], expectedResult: "Running" },
  pendingValue: "Pending",
  feature: COMPUTE_FEATURES.reboot,
  disruptive: true,
  requiresTypedName: false,
  impactStatement: "The VM restarts and its workloads are interrupted.",
};

export const ENTER_MAINTENANCE: OperationPublic = {
  name: op("Enter_Maintenance"),
  targetKind: COMPUTE_KINDS.host,
  validity: { stateField: "maintenanceMode", validFrom: [false], expectedResult: true },
  feature: COMPUTE_FEATURES.enterMaintenance,
  disruptive: true,
  requiresTypedName: true,
  impactStatement: "The provider stops placing new VMs on the Host.",
};

export const DISCONNECT: OperationPublic = {
  name: op("Disconnect_Interface"),
  targetKind: VIF_KIND,
  validity: {
    stateField: "connectionState",
    validFrom: ["Connected"],
    expectedResult: "Disconnected",
  },
  pendingValue: "Pending",
  feature: NET_FEATURE,
  disruptive: true,
  requiresTypedName: false,
  impactStatement: "{target.mac} passes no new traffic.",
};

export const COMPUTE_OPS_DECL: ExtensionDeclarationPublic = {
  ...COMPUTE_PUBLIC_DECLARATION,
  operations: [POWER_ON, POWER_OFF, REBOOT, ENTER_MAINTENANCE],
};

export const NETWORK_OPS_DECL: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [
    {
      name: VIF_KIND,
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "vif",
      fields: [{ name: "connectionState", label: "Connection state", forDisplay: true }],
      features: [NET_FEATURE],
    },
  ],
  linkKinds: [],
  associationKinds: [],
  viewLayer: "Network",
  operations: [DISCONNECT],
};

/** The fixture list of `overlay-dom.ts` with the Operation declarations. */
export function operationsListResponse(): DataHallListResponse {
  return { ...overlayListResponse(), extensions: [COMPUTE_OPS_DECL, NETWORK_OPS_DECL] };
}

/** The Layout and state of `LAB_HALL`: a VM_Rack with both VMs and a Host_Rack with the Host. */
export function operationsHallResponse(): LayoutAndState {
  const base = fixedHallResponse(
    [
      {
        id: "row-1",
        racks: [
          {
            id: "rack-1",
            position: 1,
            slotCount: 4,
            placements: [
              [VM_RUN, 1, 1],
              [VM_STOP, 2, 1],
            ],
          },
          { id: "rack-2", position: 2, slotCount: 4, placements: [[HOST, 1, 1]] },
        ],
      },
    ],
    {
      components: [
        {
          ...fixedComponent(VIF, VM_RUN, "rear"),
          kind: VIF_KIND,
          name: "eth0",
          fields: { connectionState: "Connected", mac: "02:00:00:00:00:01" },
        },
      ],
    },
  );
  const [vmRack, hostRack] = base.dataHall.rows[0]?.racks ?? [];
  if (vmRack === undefined || hostRack === undefined) throw new Error("no racks");
  vmRack.rackKind = COMPUTE_KINDS.vmRack;
  for (const p of vmRack.placements) p.equipmentKind = COMPUTE_KINDS.vmServer;
  hostRack.rackKind = COMPUTE_KINDS.hostRack;
  for (const p of hostRack.placements) p.equipmentKind = COMPUTE_KINDS.hostServer;
  const entity = (key: EntityKey, kind: KindName, name: string, fields: Record<string, unknown>) =>
    ({
      key,
      providerId: `${name}-id`,
      kind,
      name,
      region: "region-1",
      availabilityZone: "az-1",
      healthSignals: [],
      fields,
    }) as LayoutAndState["entities"][number];
  base.entities = [
    entity(VM_RUN, COMPUTE_KINDS.vm, "web-01", { powerState: "Running" }),
    entity(VM_STOP, COMPUTE_KINDS.vm, "web-02", { powerState: "Stopped" }),
    entity(HOST, COMPUTE_KINDS.host, "esx-01", { maintenanceMode: false }),
  ];
  base.capabilitySet = [...COMPUTE_FEATURE_IDS, NET_FEATURE];
  return base;
}

export const SIGN_IN = { method: "simulated", displayName: "Simulated sign-in" } as const;

/** The Session's Cloud_Identity status for the Cloud_Connection of `LAB_HALL`. */
export function labIdentity(state: CloudIdentityStatus["state"]): CloudIdentityStatus {
  return {
    connectionId: LAB,
    connectionName: "Lab",
    signIn: SIGN_IN,
    state,
    ...(state === "none" ? {} : { identityName: "alice@lab" }),
  };
}

// ---------------------------------------------------------------------------------------------
// The operations controller on the fixture hall, with a scripted fake `fetch`
// ---------------------------------------------------------------------------------------------

/** One request that the controller sent. */
export interface SentRequest {
  url: string;
  method: string;
  body: unknown;
}

/** A scripted answer of the fake `fetch`: status and JSON body. */
export interface ScriptedAnswer {
  status: number;
  json: unknown;
}

export interface ControllerHarness {
  store: AppStore;
  controller: OperationsController;
  identities: Signal<readonly CloudIdentityStatus[]>;
  requests: SentRequest[];
  /** The POSTs to the Operation route. */
  operationRequests(): unknown[];
  announcements: string[];
  /** Delivers an `operation-update` message of the State_Sync socket. */
  pushUpdate(operation: SessionOperation): void;
}

const harnessControllers: OperationsController[] = [];

/** Disposes every controller that `controllerHarness` made. */
export function disposeControllers(): void {
  for (const controller of harnessControllers.splice(0)) controller.dispose();
}

/**
 * The real operations controller on a store with `LAB_HALL` open. `answer` gives the fake
 * `fetch`'s answer to the Operation route's POST; the permission route answers Permitted for every
 * Operation, and the GET of the Session's Operations answers `sessionOperations`.
 */
export function controllerHarness(
  options: {
    answer?: (body: OperationRequestBody) => Promise<ScriptedAnswer>;
    sessionOperations?: SessionOperation[];
    identity?: CloudIdentityStatus["state"];
  } = {},
): ControllerHarness {
  const { store } = storeHarness();
  receiveList(store, operationsListResponse());
  store.openDataHall(LAB_HALL);
  receiveHall(store, operationsHallResponse());
  const identities = signal<readonly CloudIdentityStatus[]>([
    labIdentity(options.identity ?? "connected"),
  ]);
  const requests: SentRequest[] = [];
  const announcements: string[] = [];
  const listeners = new Set<(message: OperationUpdateMessage) => void>();
  const decls = [COMPUTE_OPS_DECL, NETWORK_OPS_DECL];
  const respond = async (url: string, method: string, body: unknown): Promise<ScriptedAnswer> => {
    const path = new URL(url).pathname;
    if (path === OPERATION_ROUTES.permissions) {
      const { targets } = body as { targets: string[] };
      return {
        status: 200,
        json: {
          permissions: targets.flatMap((target) =>
            decls
              .flatMap((d) => d.operations)
              .map((o) => ({ target, operation: o.name, permission: "Permitted" })),
          ),
        },
      };
    }
    if (method === "GET") {
      return { status: 200, json: { operations: options.sessionOperations ?? [] } };
    }
    if (options.answer !== undefined) return options.answer(body as OperationRequestBody);
    return { status: 202, json: acceptedOperation(body as OperationRequestBody) };
  };
  const fetch: OperationsFetch = async (url, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    requests.push({ url, method: init.method, body });
    const answer = await respond(url, init.method, body);
    return { ok: answer.status < 300, status: answer.status, json: async () => answer.json };
  };
  const controller = createOperationsController({
    store,
    identities,
    backend: {
      onOperationUpdate: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    api: { baseUrl: "https://rackwalk.example.com", fetch },
    announce: (text) => announcements.push(text),
    onSessionEnded: () => {},
    logger: { warn: () => {} },
    timers: { setInterval: () => 1, clearInterval: () => {} },
  });
  harnessControllers.push(controller);
  return {
    store,
    controller,
    identities,
    requests,
    operationRequests: () =>
      requests
        .filter(
          (r) => r.method === "POST" && new URL(r.url).pathname === OPERATION_ROUTES.operations,
        )
        .map((r) => r.body),
    announcements,
    pushUpdate: (operation) => {
      for (const listener of [...listeners]) {
        listener({ type: OPERATION_UPDATE_MESSAGE_TYPE, operation });
      }
    },
  };
}

let operationCount = 0;

/** The `SessionOperation` of an accepted request on the fixture hall. */
export function acceptedOperation(
  body: OperationRequestBody,
  extra: Partial<SessionOperation> = {},
): SessionOperation {
  operationCount += 1;
  const names: Record<string, string> = {
    [VM_RUN]: "web-01",
    [VM_STOP]: "web-02",
    [HOST]: "esx-01",
    [VIF]: "eth0",
  };
  const isVif = body.target === VIF;
  return {
    id: `00000000-0000-4000-8000-${String(operationCount).padStart(12, "0")}` as OperationId,
    operation: body.operation,
    target: {
      key: body.target,
      kind: isVif ? VIF_KIND : body.target === HOST ? COMPUTE_KINDS.host : COMPUTE_KINDS.vm,
      name: names[body.target] ?? body.target,
      ...(isVif ? { entityName: "web-01" } : {}),
      connectionId: LAB,
      dataHall: LAB_HALL,
    },
    status: "Submitted",
    submittedAt: 1_700_000_000_000,
    ...extra,
  };
}
