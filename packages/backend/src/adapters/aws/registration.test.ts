// Unit tests of the AWS Production_Adapter registration (administration tasks.md, task 7.19;
// Req 2.2, 2.3, 2.4, 2.11) with the Compute_Extension. No test reaches AWS: the context holds no
// credentials, so the read client fails before any request.
import {
  CHANGE_EVENTS_FEATURE,
  type CloudConnection,
  COMPUTE_FEATURES,
  type ConnectionId,
} from "@rackwalk/contract";
import { describe, expect, it, vi } from "vitest";
import { fakeAdapterRuntime } from "../../../test/support/fake-runtime.js";
import { SecretValue } from "../../config/secrets.js";
import { buildExtensionRegistry } from "../../extensions/registry.js";
import { awsAdapterConstructor } from "./registration.js";

/** The input of every STS command, which the stand-in refuses so that nothing else is read. */
const stsInputs = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("@aws-sdk/client-sts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sts")>();
  class RecordingStsClient {
    send(command: { readonly input: Record<string, unknown> }): Promise<never> {
      stsInputs.push({ ...command.input });
      return Promise.reject(
        Object.assign(new Error("The recording STS sender refuses every call."), {
          name: "AccessDenied",
          $metadata: { httpStatusCode: 403 },
        }),
      );
    }
    destroy(): void {}
  }
  return { ...actual, STSClient: RecordingStsClient };
});

const CONNECTION: CloudConnection = {
  id: "aws-1" as ConnectionId,
  name: "AWS",
  adapterType: "aws",
  credentials: { accessKey: { env: "LAB_ACCESS_KEY" } },
  capabilityRemovals: [],
  excludedResourceTypes: [],
};

describe("awsAdapterConstructor", () => {
  it("gives a Capability_Set with virtual-machines and the VM Operations, and no Host, maintenance, or Change_Event feature", () => {
    const built = buildExtensionRegistry({});
    if (!built.ok) {
      throw new Error(built.faults.map((fault) => fault.message).join("\n"));
    }
    const { runtime } = fakeAdapterRuntime();
    const adapter = awsAdapterConstructor(CONNECTION, { registry: built.registry, runtime });

    expect(adapter.capabilitySet).toContain("virtual-machines");
    for (const feature of [
      COMPUTE_FEATURES.powerOn,
      COMPUTE_FEATURES.powerOff,
      COMPUTE_FEATURES.forcePowerOff,
      COMPUTE_FEATURES.reboot,
      COMPUTE_FEATURES.suspend,
      COMPUTE_FEATURES.resume,
    ]) {
      expect(adapter.capabilitySet).toContain(feature);
    }
    for (const feature of [
      COMPUTE_FEATURES.hosts,
      COMPUTE_FEATURES.hostMaintenance,
      COMPUTE_FEATURES.enterMaintenance,
      COMPUTE_FEATURES.exitMaintenance,
      CHANGE_EVENTS_FEATURE,
    ]) {
      expect(adapter.capabilitySet).not.toContain(feature);
    }
    expect(adapter.subscribeChangeEvents).toBeUndefined();
  });

  it("assumes a saved Cloud_Connection's role with the deployment's ExternalId and a configured one's as before", async () => {
    const built = buildExtensionRegistry({});
    if (!built.ok) {
      throw new Error(built.faults.map((fault) => fault.message).join("\n"));
    }
    const { runtime } = fakeAdapterRuntime();
    const roleArn = "arn:aws:iam::123456789012:role/reader";
    const values = { roleArn: new SecretValue(roleArn) };
    const credentials = { current: () => values };
    const id = "c11dfe5b-6ef4-4d46-bc2f-8b0324f20efa" as ConnectionId;
    const externalId = "Zk3v9QJ8pXbW2mT5nR7yL1cA4dF6hG0sK-uE_oI8qVw";
    let asked = 0;
    const context = {
      registry: built.registry,
      runtime,
      credentials,
      deploymentExternalId: () => {
        asked += 1;
        return externalId;
      },
    };
    stsInputs.splice(0);

    const saved = awsAdapterConstructor(
      { ...CONNECTION, id, connectionKind: "always-on" },
      context,
    );
    const configured = awsAdapterConstructor(CONNECTION, context);
    expect((await saved.authenticate()).outcome).toBe("authentication-error");
    expect((await configured.authenticate()).outcome).toBe("authentication-error");

    expect(stsInputs).toEqual([
      { RoleArn: roleArn, RoleSessionName: `rackwalk-${id}`, ExternalId: externalId },
      { RoleArn: roleArn, RoleSessionName: "rackwalk-read" },
    ]);
    expect(asked).toBe(1);
  });
});
