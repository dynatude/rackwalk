// Property 11 of the vm-operations design (tasks.md, task 6.11; Req 6.4): the Operations that the
// OperationService passes to `checkPermissions` for a target are exactly the declared Operations
// of the target's kind that are in the Capability_Set, and the response holds one answer for each
// of them, Unknown where the Cloud_Adapter gives none.
//
// The declarations are the Compute_Extension alone, the Compute_Extension with the fixture
// Extension, or the Compute_Extension with a fixture whose Operations are generated. The
// Capability_Set of the Cloud_Connection is any subset of the registry's features. The requested
// targets are held entities and Components, repeats, and a key that the Inventory does not hold.
// The Cloud_Adapter answers some Operations and leaves the others out, throws, or is missing, and
// the Session holds a Cloud_Identity for the Cloud_Connection or not.
import {
  type CapabilitySet,
  type ComponentKey,
  type ConnectionId,
  type EntityKey,
  type KindName,
  type OperationName,
  type OperationPermission,
  type OperationTarget,
  operationInCapabilitySet,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbInventory,
  COMPUTE_REGISTRY,
  FIXTURE_REGISTRY,
} from "../../test/support/arb/inventory.js";
import { arbFixtureWithOperations } from "../../test/support/arb/operation-decls.js";
import { operationDeclsOf } from "../../test/support/arb/operations.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { FIXTURE_EXTENSION_NAME, fixtureExtension } from "../../test/support/fixture-extension.js";
import { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import type { SessionKey, UserId } from "../auth/session-store.js";
import { entityKey } from "../core/keys.js";
import { computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { StateSync } from "../sync/state-sync.js";
import { createWorldState } from "../sync/world-state.js";
import { OperationService } from "./operation-service.js";

const T0 = 1_000_000;

const SESSION = {
  key: "session-1" as SessionKey,
  userId: "user-1" as UserId,
  identity: { issuer: "https://idp", subject: "ada", displayName: "Ada" },
};

/** The Compute_Extension with a fixture whose Operations are generated. */
const arbGeneratedRegistry: fc.Arbitrary<ExtensionRegistry> = arbFixtureWithOperations().map(
  (declaration) => {
    const result = buildExtensionRegistry(
      { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } },
      [computeExtension, { ...fixtureExtension, declaration }],
    );
    if (!result.ok) throw new Error(result.faults.map((fault) => fault.message).join("; "));
    return result.registry;
  },
);

const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 2 },
  { arbitrary: fc.constant(COMPUTE_REGISTRY), weight: 1 },
  { arbitrary: arbGeneratedRegistry, weight: 2 },
);

/** How the Cloud_Adapter answers a permission check. */
type AdapterMode = "answers" | "throws" | "missing";

const arbCase = arbRegistry.chain((registry) =>
  arbInventory({ registry, minConnections: 1, maxConnections: 1 }).chain(({ connections }) => {
    const connection = connections[0];
    if (connection === undefined) throw new RangeError("arbInventory gave no Cloud_Connection");
    const inventory = connection.inventory;
    const keys: (EntityKey | ComponentKey)[] = [
      ...inventory.entities.map(({ key }) => key),
      ...inventory.components.map(({ key }) => key),
    ];
    const unheld = entityKey(connection.raw.connectionId, "not-held-by-the-inventory");
    return fc.record({
      registry: fc.constant(registry),
      connectionId: fc.constant(connection.raw.connectionId),
      inventory: fc.constant(inventory),
      receivedAt: fc.constant(connection.raw.receivedAt),
      capabilitySet: fc.subarray(registry.features.map(({ id }) => id)),
      targets: fc.array(fc.constantFrom(...keys, unheld), { maxLength: 24 }),
      withIdentity: fc.boolean(),
      mode: fc.constantFrom<AdapterMode>("answers", "answers", "answers", "throws", "missing"),
      answerOf: fc.func<[string], OperationPermission | undefined>(
        fc.constantFrom("Permitted", "Refused", "Unknown", undefined),
      ),
    });
  }),
);

interface Check {
  readonly target: OperationTarget;
  readonly operations: readonly OperationName[];
}

/** The key by which the fake adapter derives its answer for one target and Operation. */
function answerKey(kind: string, providerId: string, entityProviderId: string | undefined) {
  return `${kind}|${providerId}|${entityProviderId ?? ""}`;
}

describe("OperationService.permissions", () => {
  it("checks exactly the Operations in the Capability_Set and answers each, Unknown by default", async () => {
    // Feature: vm-operations, Property 11: Permission checks cover the Operations in the Capability_Set
    // **Validates: Requirements 6.4**
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const time = new FakeTime(T0);
        const sync = new StateSync({
          clock: time,
          timers: time,
          storage: { saveLayout: () => {} },
          sink: () => {},
        });
        const empty = createWorldState({
          connectionId: c.connectionId,
          settings: {
            registry: c.registry,
            layoutOptions: resolveLayoutOptions({
              registry: c.registry,
              config: {},
              layoutDefinition: null,
            }),
            layoutDefinitions: [],
            configuredRules: [],
          },
          capabilitySet: c.capabilitySet as CapabilitySet,
          refreshInterval: 30_000,
        });
        sync.addConnection(
          applyRefresh(
            empty,
            { inventory: c.inventory, order: { basis: "sequence", value: 1 } },
            c.receivedAt,
          ),
          {
            readOne: () => Promise.resolve({ outcome: "provider-error", problem: "no reads" }),
          },
        );

        const credentials = new CloudCredentials({ token: "ada-token" });
        const checks: Check[] = [];
        const passed: unknown[] = [];
        const operations = {
          submit: () => Promise.reject(new Error("no submissions in this property")),
          checkPermissions: (
            target: OperationTarget,
            names: readonly OperationName[],
            given: unknown,
          ): Promise<ReadonlyMap<OperationName, OperationPermission>> => {
            checks.push({ target, operations: [...names] });
            passed.push(given);
            if (c.mode === "throws") return Promise.reject(new Error("provider unreachable"));
            const base = answerKey(target.kind, target.providerId, target.entityProviderId);
            const answers = new Map<OperationName, OperationPermission>();
            for (const name of names) {
              const answer = c.answerOf(`${base}|${name}`);
              if (answer !== undefined) answers.set(name, answer);
            }
            // An answer for an Operation that was not asked about is ignored.
            answers.set("Not_Asked" as OperationName, "Permitted");
            return Promise.resolve(answers);
          },
        };
        const service = new OperationService({
          clock: time,
          timers: time,
          registry: c.registry,
          stateSync: sync,
          storage: {
            saveActiveOperation: () => {},
            deleteActiveOperation: () => {},
            loadActiveOperations: () => [],
          },
          vault: {
            credentialsFor: (key, userId, connectionId: ConnectionId) =>
              c.withIdentity &&
              key === SESSION.key &&
              userId === SESSION.userId &&
              connectionId === c.connectionId
                ? credentials
                : undefined,
          },
          adapterOf: (connectionId) =>
            c.mode === "missing" || connectionId !== c.connectionId ? undefined : { operations },
          sessionClients: { send: () => {} },
          operationTimeoutMs: 60_000,
        });

        const response = await service.permissions(SESSION, c.targets);

        // The oracle: each held target's kind, its answer key, and its Operations in the set.
        const decls = [...operationDeclsOf(c.registry).values()];
        const entities = new Map(c.inventory.entities.map((entity) => [entity.key, entity]));
        const held = new Map<string, { kind: KindName; answerBase: string }>();
        for (const entity of c.inventory.entities) {
          held.set(entity.key, {
            kind: entity.kind,
            answerBase: answerKey(entity.kind, entity.providerId, undefined),
          });
        }
        for (const component of c.inventory.components) {
          held.set(component.key, {
            kind: component.kind,
            answerBase: answerKey(
              component.kind,
              component.providerId,
              entities.get(component.entityKey)?.providerId,
            ),
          });
        }
        const inSet = (kind: KindName): OperationName[] => {
          const features = c.registry.kind(kind)?.features ?? [];
          return decls
            .filter(
              (decl) =>
                decl.targetKind === kind &&
                operationInCapabilitySet(decl, features, c.capabilitySet as CapabilitySet),
            )
            .map((decl) => decl.name);
        };

        const expectedChecks: string[] = [];
        const expectedEntries: string[] = [];
        if (c.withIdentity) {
          for (const target of new Set(c.targets)) {
            const item = held.get(target);
            if (item === undefined) continue;
            const names = inSet(item.kind);
            if (names.length > 0 && c.mode !== "missing") {
              expectedChecks.push(`${item.answerBase} ${[...names].sort().join(",")}`);
            }
            for (const name of names) {
              const answer =
                c.mode === "answers" ? c.answerOf(`${item.answerBase}|${name}`) : undefined;
              expectedEntries.push(`${target} ${name} ${answer ?? "Unknown"}`);
            }
          }
        }

        // The Operations passed to checkPermissions, once each, with the vault's credentials.
        for (const check of checks) {
          expect(new Set(check.operations).size).toBe(check.operations.length);
        }
        expect(
          checks
            .map(
              ({ target, operations: names }) =>
                `${answerKey(target.kind, target.providerId, target.entityProviderId)} ${[...names].sort().join(",")}`,
            )
            .sort(),
        ).toEqual(expectedChecks.sort());
        for (const given of passed) expect(given).toBe(credentials);

        // One answer per Operation in the set, Unknown where the adapter gives none.
        expect(
          response.permissions
            .map(({ target, operation, permission }) => `${target} ${operation} ${permission}`)
            .sort(),
        ).toEqual(expectedEntries.sort());
      }),
      { numRuns: 100 },
    );
  });
});
