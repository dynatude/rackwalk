// Feature: hall-polish, Property 35: Tags are deterministic and ordered.
// For all seeds and Simulated_Adapter settings, generating the Inventory twice gives the same tags
// for each Host and VM, from zero to three per entity; and for all tag sets, the Cloud_Adapter
// reports the tags as `name=value` entries in the order of the tag names by UTF-16 code units.
//
// **Validates: Requirements 25.2, 25.5, 25.6**
//
// - The generator: `generateWorld` twice over `arbSimSettings` (with `arbSimRegistry`, so the
//   Compute_Extension alone, with the fixture Extension, and disabled) and the case's seed. Each
//   Host and VM carries equal tags in both runs: zero to three entries of distinct names of
//   `SIMULATED_TAGS`, each with one of the name's values, in name order.
// - `tagEntries` directly, over generated tag sets.
// - The AWS and Azure VM readers (`readAwsVms`, `readAzureVms`) over the mock clients, with each
//   instance's generated tags served as EC2 `Tags` and as the `tags` of the ARM virtual machine.
//
// Tag names and values mix short strings, full-Unicode strings (so that names with characters
// beyond U+FFFF meet names with characters near U+FFFF, where the order by UTF-16 code units and
// the order by code points differ), and fixed names such as `Name`, `__proto__`, and
// integer-like names, which `Object.keys` would list first. The expected order is computed by
// code units here, independently of `tagEntries`.
import { type ComputeItems, type RawEntity, tagEntries } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AwsClient, parseAwsInstanceArn } from "../src/adapters/aws/client.js";
import { readAwsVms } from "../src/adapters/aws/compute-provider.js";
import { awsInstanceIsVm } from "../src/adapters/aws/power-state.js";
import { AzureClient } from "../src/adapters/azure/client.js";
import { readAzureVms } from "../src/adapters/azure/compute-provider.js";
import type { CredentialSource } from "../src/adapters/factory.js";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import {
  generateWorld,
  MAX_SIMULATED_TAGS,
  SIMULATED_TAGS,
  type SimWorld,
} from "../src/adapters/simulated/generate.js";
import { SecretValue } from "../src/config/secrets.js";
import {
  arbProviderInstances,
  azureInstanceId,
  type ProviderInstance,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import {
  arbSimRegistry,
  arbSimSettings,
  type SimSettingsCase,
} from "./support/arb/sim-settings.js";
import { mockAwsSdk } from "./support/mock-aws-client.js";
import { AZURE_MOCK_SUBSCRIPTION, mockAzureApis } from "./support/mock-azure-client.js";

const NUM_RUNS = 100;

// ---------------------------------------------------------------------------------------------
// The expected order
// ---------------------------------------------------------------------------------------------

/** Compares two strings by UTF-16 code units, a prefix first. */
function compareCodeUnits(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = a.charCodeAt(index) - b.charCodeAt(index);
    if (difference !== 0) {
      return difference;
    }
  }
  return a.length - b.length;
}

type TagPair = readonly [name: string, value: string];

/** The `name=value` entries of distinct-named pairs, in the order of the names by code units. */
function expectedEntries(pairs: readonly TagPair[]): string[] {
  return [...pairs]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([name, value]) => `${name}=${value}`);
}

/** The pairs as a tag record; `Object.fromEntries` keeps a `__proto__` name an own property. */
function tagRecord(pairs: readonly TagPair[]): Record<string, string> {
  return Object.fromEntries(pairs);
}

// ---------------------------------------------------------------------------------------------
// Generated tag sets
// ---------------------------------------------------------------------------------------------

const arbTagName: fc.Arbitrary<string> = fc.oneof(
  fc.string({ minLength: 1, maxLength: 8 }),
  fc.string({ unit: "binary", minLength: 1, maxLength: 4 }),
  fc.constantFrom(
    "Name",
    "name",
    "env",
    "Env",
    "__proto__",
    "constructor",
    "2",
    "10",
    "a=b",
    "\uFFFF",
    "\u{1F600}",
    "\uFF5E",
    "\u00E9",
  ),
);

const arbTagValue: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 8 }),
  fc.string({ unit: "binary", maxLength: 4 }),
  fc.constantFrom("", "=", "a=b", "prod"),
);

/** Tag sets of distinct names, empty ones included. */
const arbTagSet: fc.Arbitrary<TagPair[]> = fc.uniqueArray(fc.tuple(arbTagName, arbTagValue), {
  selector: ([name]) => name,
  maxLength: 8,
});

interface TaggedInstances {
  readonly instances: ProviderInstance[];
  /** The tag set of each instance, by position. */
  readonly tags: TagPair[][];
  /** Whether an Azure machine without tags omits its `tags`, as ARM may, instead of giving `{}`. */
  readonly omitEmpty: boolean[];
}

const arbTaggedInstances: fc.Arbitrary<TaggedInstances> = arbProviderInstances().chain(
  (instances) =>
    fc.record({
      instances: fc.constant(instances),
      tags: fc.array(arbTagSet, { minLength: instances.length, maxLength: instances.length }),
      omitEmpty: fc.array(fc.boolean(), {
        minLength: instances.length,
        maxLength: instances.length,
      }),
    }),
);

// ---------------------------------------------------------------------------------------------
// The mock clients
// ---------------------------------------------------------------------------------------------

function source(values: Record<string, string>): CredentialSource {
  const held = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, new SecretValue(value)]),
  );
  return { current: () => held };
}

const AWS_KEY = source({ accessKeyId: "AKIA-read", secretAccessKey: "read-secret" });
const AZURE_SP = source({
  tenantId: "tenant",
  clientId: "client",
  clientSecret: "sp-secret",
  subscriptionId: AZURE_MOCK_SUBSCRIPTION,
});

const EMPTY: ComputeItems = { regions: [], availabilityZones: [], entities: [] };

/** The `tags` field of each reported VM, by provider identifier. */
function tagsByProviderId(
  entities: readonly RawEntity[] | undefined,
  idOf: (providerId: string) => string,
): Map<string, unknown> {
  return new Map((entities ?? []).map((entity) => [idOf(entity.providerId), entity.fields.tags]));
}

// ---------------------------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------------------------

function worldOf(c: SimSettingsCase): SimWorld {
  const capabilitySet = simulatedCapabilitySet(c.registry, {
    simSettings: c.settings,
    capabilityRemovals: [...c.capabilityRemovals],
  });
  return generateWorld(c.settings, c.registry.declarations, c.seed, {
    capabilitySet,
    excludedResourceTypes: [],
    startTime: c.loadedAt,
  });
}

/** The `tags` of every Host and VM, by provider identifier. */
function computeTags(world: SimWorld): Map<string, unknown> {
  return new Map(
    [...world.hosts, ...world.vms].map((entity) => [entity.providerId, entity.fields.tags]),
  );
}

/** Zero to three entries of distinct `SIMULATED_TAGS` names with one of their values, in order. */
function expectSimulatedTagSet(tags: unknown): void {
  expect(Array.isArray(tags)).toBe(true);
  const entries = tags as string[];
  expect(entries.length).toBeLessThanOrEqual(MAX_SIMULATED_TAGS);
  const pairs = entries.map((entry): TagPair => {
    const separator = entry.indexOf("=");
    expect(separator).toBeGreaterThan(0);
    return [entry.slice(0, separator), entry.slice(separator + 1)];
  });
  for (const [name, value] of pairs) {
    expect(Object.hasOwn(SIMULATED_TAGS, name)).toBe(true);
    expect(SIMULATED_TAGS[name]).toContain(value);
  }
  expect(new Set(pairs.map(([name]) => name)).size).toBe(pairs.length);
  expect(entries).toStrictEqual(expectedEntries(pairs));
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-polish, Property 35: Tags are deterministic and ordered", () => {
  it("generates the same zero to three ordered tags for each Host and VM from the same seed and settings", () => {
    let tagged = 0;
    let untagged = 0;
    fc.assert(
      fc.property(arbSimSettings({ registry: arbSimRegistry }), (c) => {
        const first = computeTags(worldOf(c));
        const second = computeTags(worldOf(c));
        expect(second).toStrictEqual(first);
        for (const tags of first.values()) {
          expectSimulatedTagSet(tags);
          if ((tags as string[]).length === 0) {
            untagged += 1;
          } else {
            tagged += 1;
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
    // The property is not vacuous: some generated Hosts and VMs carry tags and some carry none.
    expect(tagged).toBeGreaterThan(0);
    expect(untagged).toBeGreaterThan(0);
  });

  it("tagEntries gives name=value entries in the order of the names by UTF-16 code units", () => {
    fc.assert(
      fc.property(arbTagSet, (pairs) => {
        expect(tagEntries(tagRecord(pairs))).toStrictEqual(expectedEntries(pairs));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("readAwsVms reports each VM's EC2 tags as ordered name=value entries", async () => {
    await fc.assert(
      fc.asyncProperty(arbTaggedInstances, async ({ instances, tags }) => {
        const served = toAwsMockInstances(instances).map((entry, index) => ({
          ...entry,
          instance: {
            ...entry.instance,
            Tags: (tags[index] ?? []).map(([Key, Value]) => ({ Key, Value })),
          },
        }));
        const mock = mockAwsSdk({ instances: served });
        const client = new AwsClient({ credentials: AWS_KEY, sdk: mock.sdk });
        const { entities } = await readAwsVms({ client, compute: EMPTY });
        const reported = tagsByProviderId(
          entities,
          (providerId) => parseAwsInstanceArn(providerId)?.instanceId ?? providerId,
        );
        const vms = instances.flatMap((entry, index) =>
          awsInstanceIsVm(entry.aws.stateName) ? [{ entry, pairs: tags[index] ?? [] }] : [],
        );
        expect(reported.size).toBe(vms.length);
        for (const { entry, pairs } of vms) {
          expect(reported.get(entry.aws.instanceId)).toStrictEqual(expectedEntries(pairs));
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("readAzureVms reports each VM's ARM tags as ordered name=value entries", async () => {
    await fc.assert(
      fc.asyncProperty(arbTaggedInstances, async ({ instances, tags, omitEmpty }) => {
        const world = toAzureMockWorld(instances);
        const vms = world.vms.map((vm, index) => {
          const pairs = tags[index] ?? [];
          return pairs.length === 0 && omitEmpty[index] === true
            ? vm
            : { ...vm, tags: tagRecord(pairs) };
        });
        const mock = mockAzureApis({ ...world, vms });
        const client = new AzureClient({ credentials: AZURE_SP, createApis: mock.createApis });
        const { entities } = await readAzureVms({ client, compute: EMPTY });
        const reported = tagsByProviderId(entities, (providerId) => providerId);
        expect(reported.size).toBe(instances.length);
        for (const [index, entry] of instances.entries()) {
          expect(reported.get(azureInstanceId(entry))).toStrictEqual(
            expectedEntries(tags[index] ?? []),
          );
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
