// Smoke test of the administration wiring (administration tasks.md, task 12.7; Req 2.1).
//
// - The factory constructs the `aws` and `azure` Production_Adapters from the build's
//   `PRODUCTION_ADAPTER_CONSTRUCTORS`, registered beside the Simulated_Adapter, with the Cloud_Sign_In of each
//   provider's flow. Without them, or for a type that no constructor serves, it gives the
//   `unregistered-adapter-type` fault, and `createBackend` refuses to start on it. No adapter is
//   asked to read, so nothing reaches a provider.
// - The backend starts with the constructors and flows that `main.ts` passes, so the access gate's
//   `onRoute` check accepted every route. Each admin route is registered and declares its
//   Permission_Matrix action: without a Session it answers 401; a Member gets the 403 and the one
//   `authorization-error` Audit_Entry naming the route's action and route pattern; an
//   Administrator passes the gate.
import type {
  CloudAdapterType,
  CloudConnection,
  ConnectionId,
  RackwalkAction,
} from "@rackwalk/contract";
import { isPermitted } from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import {
  createCloudAdapters,
  DEFAULT_ADAPTER_CONSTRUCTORS,
  DEFAULT_CLOUD_SIGN_IN_FLOWS,
} from "../src/adapters/factory.js";
import { ProductionAdapter } from "../src/adapters/production-adapter.js";
import {
  PRODUCTION_ADAPTER_CONSTRUCTORS,
  PRODUCTION_CLOUD_SIGN_IN_FLOWS,
} from "../src/adapters/production-adapters.js";
import { ADMIN_ROUTES } from "../src/administration/routes.js";
import { authorizationReason } from "../src/audit/audit-entry.js";
import { createBackend } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { withAccessAndAudit } from "./support/access-config.js";
import { FakeIdentityProvider } from "./support/fake-identity-provider.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { MemoryAuditOutput } from "./support/memory-audit-output.js";
import { createSignedInBackend, type SignedInBackend } from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-28T09:00:00Z. */
const START = Date.UTC(2026, 10, 28, 9, 0, 0);

/** The adapter constructors and Cloud_Sign_In flows that `main.ts` passes to `createBackend`. */
const ALL_CONSTRUCTORS = { ...DEFAULT_ADAPTER_CONSTRUCTORS, ...PRODUCTION_ADAPTER_CONSTRUCTORS };
const ALL_FLOWS = { ...DEFAULT_CLOUD_SIGN_IN_FLOWS, ...PRODUCTION_CLOUD_SIGN_IN_FLOWS };

/** Every admin route by method, with the Permission_Matrix action that it declares. */
const ADMIN_ROUTE_ACTIONS: readonly (readonly [
  method: "GET" | "POST" | "PUT" | "DELETE",
  route: string,
  action: RackwalkAction,
])[] = [
  ["GET", ADMIN_ROUTES.connections, "manage-cloud-connections"],
  ["POST", ADMIN_ROUTES.connections, "manage-cloud-connections"],
  ["PUT", ADMIN_ROUTES.connection, "manage-cloud-connections"],
  ["DELETE", ADMIN_ROUTES.connection, "manage-cloud-connections"],
  ["POST", ADMIN_ROUTES.testNew, "manage-cloud-connections"],
  ["POST", ADMIN_ROUTES.testExisting, "manage-cloud-connections"],
  ["POST", ADMIN_ROUTES.layoutUpload, "manage-layout-definitions"],
  ["POST", ADMIN_ROUTES.layoutApply, "manage-layout-definitions"],
  ["GET", ADMIN_ROUTES.layoutExport, "manage-layout-definitions"],
  ["POST", ADMIN_ROUTES.topologyUpload, "manage-topology-definitions"],
  ["POST", ADMIN_ROUTES.topologyApply, "manage-topology-definitions"],
  ["GET", ADMIN_ROUTES.topologyExport, "manage-topology-definitions"],
  ["GET", ADMIN_ROUTES.records, "view-administrator-records"],
];

/** The value of every path parameter of a request; nothing by these names exists. */
const PARAM_VALUE = "smoke";

const running: SignedInBackend[] = [];

afterEach(async () => {
  for (const signed of running.splice(0)) await signed.backend.stop();
});

function connectionOf(adapterType: string): CloudConnection {
  return {
    id: `${adapterType}-smoke` as ConnectionId,
    name: `${adapterType} smoke`,
    adapterType: adapterType as CloudAdapterType,
    credentials: { accessKey: { env: "SMOKE_ACCESS_KEY" } },
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
}

function registry() {
  const result = buildExtensionRegistry({});
  if (!result.ok) throw new Error(result.faults.map(({ message }) => message).join("\n"));
  return result.registry;
}

/** The route with every `:name` parameter filled in. */
function pathOf(route: string): string {
  return route.replace(/:(\w+)/g, PARAM_VALUE);
}

/** The route's parameters as the gate records them in the Audit_Entry target. */
function paramsOf(route: string): Record<string, string> {
  return Object.fromEntries([...route.matchAll(/:(\w+)/g)].map(([, name]) => [name, PARAM_VALUE]));
}

describe("administration smoke test", () => {
  it("constructs the aws and azure Production_Adapters through the factory and rejects an unregistered type", () => {
    const { runtime } = fakeAdapterRuntime(START);
    const options = { registry: registry(), runtime, cloudSignInFlows: ALL_FLOWS };

    const created = createCloudAdapters([connectionOf("aws"), connectionOf("azure")], {
      ...options,
      constructors: ALL_CONSTRUCTORS,
    });
    if (!created.ok) throw new Error(created.faults.map(({ message }) => message).join("\n"));
    const [aws, azure] = created.adapters;
    expect(created.adapters).toHaveLength(2);
    for (const [adapterType, entry] of [
      ["aws", aws],
      ["azure", azure],
    ] as const) {
      expect(entry?.connectionId).toBe(`${adapterType}-smoke`);
      expect(entry?.adapter, adapterType).toBeInstanceOf(ProductionAdapter);
      expect(entry?.cloudSignInFlow).toBe(PRODUCTION_CLOUD_SIGN_IN_FLOWS[adapterType]);
      expect(entry?.adapter.cloudSignIn).toBe(
        PRODUCTION_CLOUD_SIGN_IN_FLOWS[adapterType]?.descriptor,
      );
    }

    // A build without the Production_Adapters provides `simulated` only.
    const withoutProduction = createCloudAdapters([connectionOf("aws"), connectionOf("azure")], {
      ...options,
      constructors: DEFAULT_ADAPTER_CONSTRUCTORS,
    });
    expect(withoutProduction.ok).toBe(false);
    if (!withoutProduction.ok) {
      expect(withoutProduction.faults.map(({ type, adapterType }) => [type, adapterType])).toEqual([
        ["unregistered-adapter-type", "aws"],
        ["unregistered-adapter-type", "azure"],
      ]);
    }

    // A type that no constructor of the build serves, whatever is registered.
    const unknown = createCloudAdapters([connectionOf("aws"), connectionOf("vsphere")], {
      ...options,
      constructors: ALL_CONSTRUCTORS,
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.faults).toHaveLength(1);
      expect(unknown.faults[0]).toMatchObject({
        type: "unregistered-adapter-type",
        connection: { id: "vsphere-smoke", name: "vsphere smoke" },
        adapterType: "vsphere",
        registeredTypes: ["simulated", "aws", "azure"],
      });
    }
  });

  it("does not start a backend whose Cloud_Connection names an adapter type the build lacks", async () => {
    const { time, ticker } = fakeAdapterRuntime(START);
    const result = await createBackend(
      withAccessAndAudit({
        storage: { sqlitePath: ":memory:" },
        cloudConnections: [
          {
            id: "aws-smoke",
            name: "aws smoke",
            adapterType: "aws",
            credentials: {
              accessKeyId: { secretRef: { env: "AWS_KEY_ID" } },
              secretAccessKey: { secretRef: { env: "AWS_SECRET_KEY" } },
            },
          },
        ],
      }),
      EXTENSION_MODULES,
      time,
      {
        plainHttpForTests: true,
        identityProvider: new FakeIdentityProvider(),
        auditOutput: new MemoryAuditOutput(),
        timers: time,
        ticker,
        env: {},
        listen: { host: "127.0.0.1", port: 0 },
        onProblem: () => {},
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.faults).toHaveLength(1);
      expect(result.faults[0]).toMatchObject({
        type: "unregistered-adapter-type",
        adapterType: "aws",
      });
    }
  });

  it("starts with the build's adapters, and every admin route passes the gate's onRoute check under its Permission_Matrix action", async () => {
    const { time, ticker } = fakeAdapterRuntime(START);
    const signed = await createSignedInBackend(
      { storage: { sqlitePath: ":memory:" }, cloudConnections: [] },
      EXTENSION_MODULES,
      time,
      {
        adapterConstructors: ALL_CONSTRUCTORS,
        cloudSignInFlows: ALL_FLOWS,
        timers: time,
        ticker,
        env: {},
        listen: { host: "127.0.0.1", port: 0 },
        onProblem: () => {},
      },
    );
    running.push(signed);
    const { url } = await signed.start();
    const { backend, auditOutput } = signed;
    const member = await signed.signIn("Member");
    const admin = await signed.signIn("Administrator");

    for (const [method, route, action] of ADMIN_ROUTE_ACTIONS) {
      const label = `${method} ${route}`;
      expect(backend.server.hasRoute({ method, url: route }), label).toBe(true);
      expect(isPermitted("Member", action), label).toBe(false);
      expect(isPermitted("Administrator", action), label).toBe(true);
      const target = `${url}${pathOf(route)}`;

      const anonymous = await fetch(target, { method, headers: { origin: signed.origin } });
      await anonymous.arrayBuffer();
      expect(anonymous.status, label).toBe(401);

      let before = auditOutput.lines.length;
      const denied = await fetch(target, { method, headers: member.headers });
      await denied.arrayBuffer();
      expect(denied.status, label).toBe(403);
      const entries = auditOutput.entries.slice(before);
      expect(entries, label).toHaveLength(1);
      expect(entries[0], label).toMatchObject({
        eventType: "authorization-error",
        role: "Member",
        action,
        target: { type: "route", path: route, params: paramsOf(route) },
        outcome: "Rejected",
        reason: authorizationReason("Member", action),
      });

      before = auditOutput.lines.length;
      const allowed = await fetch(target, { method, headers: admin.headers });
      await allowed.arrayBuffer();
      expect([401, 403], label).not.toContain(allowed.status);
      const gateEntries = auditOutput.entries
        .slice(before)
        .filter((entry) => (entry as { eventType?: unknown }).eventType === "authorization-error");
      expect(gateEntries, label).toEqual([]);
    }
  }, 60_000);
});
