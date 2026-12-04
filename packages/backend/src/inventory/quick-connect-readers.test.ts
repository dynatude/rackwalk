// Unit tests of the readers shell (keyless-connections tasks.md, task 13.5; design choices 6, 7,
// and 15; criteria 2.11, 2.23, 3.3, 3.8): the read sources follow the Reading_Cloud_Identity, a
// hand-over writes a stop and then a start, the Azure check runs on connect and after a renewal,
// and a failed audit write is reported by its event type while reading goes on.
import type { CloudConnection, ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { AwsCloudCredentials } from "../adapters/aws/sign-in-flow.js";
import { AZURE_METRICS_SCOPE, AzureMetricsTokenRefusedError } from "../adapters/azure/client.js";
import type { AzurePermission } from "../adapters/azure/compute-provider.js";
import { AzureCloudCredentials } from "../adapters/azure/sign-in-flow.js";
import type { AuditEntryId, AuditEvent } from "../audit/audit-entry.js";
import type { AuditWriteResult } from "../audit/audit-log.js";
import type { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import {
  CloudIdentityVault,
  type SessionKey,
  type UserId,
  type VaultFlow,
  type VaultScopedToken,
} from "../auth/cloud-identity/vault.js";
import {
  QuickConnectReaders,
  type QuickConnectReadersOptions,
  type QuickConnectReadersProblem,
} from "./quick-connect-readers.js";

const START = 1_000_000;
const HOUR = 3_600_000;
const AWS_ID = "quick-aws" as ConnectionId;
const AZURE_ID = "quick-azure" as ConnectionId;
const ARM_SCOPE = "https://management.azure.com/.default";

const AWS_CONNECTION = {
  id: AWS_ID,
  name: "AWS quick",
  adapterType: "aws",
  connectionKind: "quick-connect",
  cloudSignIn: { options: { accountId: "111122223333", roleName: "ReadOnly" } },
} as unknown as CloudConnection;

const AZURE_CONNECTION = {
  id: AZURE_ID,
  name: "Azure quick",
  adapterType: "azure",
  connectionKind: "quick-connect",
  cloudSignIn: { options: { tenantId: "tenant-a", subscriptionId: "sub-1" } },
} as unknown as CloudConnection;

const READER_ROLE: readonly AzurePermission[] = [{ actions: ["*/read"], notActions: [] }];

function session(name: string): { key: SessionKey; userId: UserId } {
  return { key: `key-${name}` as SessionKey, userId: JSON.stringify(["idp", name]) as UserId };
}

function awsCredentials(roleName: string, accessKeyId: string): AwsCloudCredentials {
  return new AwsCloudCredentials({
    region: "eu-west-1",
    accountId: "111122223333",
    roleName,
    roleCredentials: {
      accessKeyId,
      secretAccessKey: `${accessKeyId}-secret`,
      sessionToken: `${accessKeyId}-token`,
      expiration: START + HOUR,
    },
  });
}

function azureCredentials(token: string): AzureCloudCredentials {
  return new AzureCloudCredentials({
    authorityHost: "https://login.microsoftonline.com",
    tenantId: "tenant-a",
    clientId: "app",
    scope: `${ARM_SCOPE} openid profile offline_access`,
    accessToken: { token, expiresAt: START + HOUR, endpoint: "https://management.azure.com" },
  });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function setup(options: Partial<QuickConnectReadersOptions> = {}, flow?: VaultFlow) {
  const time = new FakeTime(START);
  const audit: AuditEvent[] = [];
  const problems: QuickConnectReadersProblem[] = [];
  const changed: ConnectionId[] = [];
  const known = new Set<SessionKey>();
  let readers: QuickConnectReaders | undefined;
  const vault = new CloudIdentityVault({
    clock: time,
    timers: time,
    connections: () => [],
    flowFor: () => flow,
    onNotice: (notice) => readers?.onNotice(notice),
  });
  readers = new QuickConnectReaders({
    vault,
    sessions: {
      peek: (key) =>
        known.has(key)
          ? {
              userId: JSON.stringify(["idp", key.slice(4)]) as UserId,
              identity: { issuer: "idp", subject: key.slice(4), name: key },
              role: "Member",
              lastRequestIp: "192.0.2.1",
            }
          : undefined,
    } as QuickConnectReadersOptions["sessions"],
    audit: {
      write: async (event): Promise<AuditWriteResult> => {
        audit.push(event);
        return { ok: true, id: `entry-${audit.length}` as AuditEntryId };
      },
    },
    connection: (id) =>
      id === AWS_ID ? AWS_CONNECTION : id === AZURE_ID ? AZURE_CONNECTION : undefined,
    onReaderChanged: (id) => changed.push(id),
    onProblem: (problem) => problems.push(problem),
    ...options,
  });
  const connect = (
    name: string,
    connectionId: ConnectionId,
    credentials: CloudCredentials,
    identityName = name,
  ) => {
    const { key, userId } = session(name);
    known.add(key);
    vault.connect(
      key,
      userId,
      connectionId,
      { kind: "connected", identityName, credentials, renewable: false },
      time.now(),
    );
    time.advanceTo(time.now() + 1_000);
    return key;
  };
  return { vault, readers, audit, problems, changed, connect, known };
}

describe("QuickConnectReaders on AWS", () => {
  it("reads with the qualifying identity connected first and hands over when it disconnects", async () => {
    const { vault, readers, audit, changed, connect } = setup();
    const source = readers.aws(AWS_ID);
    let drops = 0;
    source.subscribe(() => drops++);
    expect(source.current()).toBeUndefined();

    connect("wrong", AWS_ID, awsCredentials("Admin", "AKIA-wrong"));
    expect(source.current()).toBeUndefined();
    const ana = connect("ana", AWS_ID, awsCredentials("ReadOnly", "AKIA-ana"));
    connect("bob", AWS_ID, awsCredentials("ReadOnly", "AKIA-bob"));

    expect(source.current()?.accessKeyId?.reveal()).toBe("AKIA-ana");
    expect(source.current()?.sessionToken?.reveal()).toBe("AKIA-ana-token");
    expect(source.current()).toBe(source.current());
    expect(drops).toBe(1);
    expect(changed).toEqual([AWS_ID]);

    await vault.disconnect(ana, AWS_ID);
    await flush();
    expect(source.current()?.accessKeyId?.reveal()).toBe("AKIA-bob");
    expect(drops).toBe(2);
    expect(
      audit.map((event) => [event.type, "cloudIdentity" in event && event.cloudIdentity]),
    ).toEqual([
      ["cloud-connection-reader-started", "ana"],
      ["cloud-connection-reader-stopped", "ana"],
      ["cloud-connection-reader-started", "bob"],
    ]);
    expect(audit[1]).toMatchObject({
      cause: "cloud-identity-disconnected",
      connection: { id: AWS_ID, name: "AWS quick" },
      role: "Member",
      clientIp: "192.0.2.1",
    });
  });

  it("stops reading at the Session end with the owner's fields kept from before", async () => {
    const { vault, readers, audit, connect, known } = setup();
    const ana = connect("ana", AWS_ID, awsCredentials("ReadOnly", "AKIA-ana"));
    known.delete(ana); // The SessionStore deletes the Session before the vault's notices.
    await vault.endSession(ana);
    await flush();
    expect(readers.aws(AWS_ID).current()).toBeUndefined();
    expect(readers.reader(AWS_ID)).toBeUndefined();
    expect(audit.at(-1)).toMatchObject({
      type: "cloud-connection-reader-stopped",
      cause: "session-ended",
      user: { subject: "ana" },
    });
  });

  it("reports a failed audit write by its event type and keeps reading", async () => {
    const { readers, problems, connect } = setup({
      audit: { write: async () => ({ ok: false }) },
    });
    connect("ana", AWS_ID, awsCredentials("ReadOnly", "AKIA-ana"));
    await flush();
    expect(readers.aws(AWS_ID).current()?.accessKeyId?.reveal()).toBe("AKIA-ana");
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "reader-audit-unwritten",
        eventType: "cloud-connection-reader-started",
        connectionId: AWS_ID,
      }),
    ]);
    expect(JSON.stringify(problems)).not.toContain("AKIA");
  });

  it("writes a stop with the deleted Cloud_Connection's cause and drops its sources", async () => {
    const { readers, audit, connect } = setup();
    connect("ana", AWS_ID, awsCredentials("ReadOnly", "AKIA-ana"));
    readers.connectionRemoved(AWS_ID);
    await flush();
    expect(readers.reader(AWS_ID)).toBeUndefined();
    expect(audit.at(-1)).toMatchObject({
      type: "cloud-connection-reader-stopped",
      cause: "cloud-connection-deleted",
    });
  });
});

describe("QuickConnectReaders on Azure", () => {
  it("qualifies after the permission check, gives the ARM token, and checks again on renewal", async () => {
    let permissions: readonly AzurePermission[] = READER_ROLE;
    const asked: string[] = [];
    const { readers, audit, connect } = setup({
      readSubscriptionPermissions: async (_connection, credentials, subscriptionId) => {
        asked.push(
          `${subscriptionId}:${(credentials as AzureCloudCredentials).reveal().accessToken.token}`,
        );
        return permissions;
      },
    });
    const credential = readers.azure(AZURE_ID);
    let drops = 0;
    credential.subscribe(() => drops++);

    const ana = connect("ana", AZURE_ID, azureCredentials("arm-ana"));
    // Not a reader before the answer of the check is in.
    expect(readers.reader(AZURE_ID)).toBeUndefined();
    await flush();
    expect(asked).toEqual(["sub-1:arm-ana"]);
    expect(readers.reader(AZURE_ID)?.key).toBe(ana);
    expect(await credential.getToken(ARM_SCOPE)).toEqual({
      token: "arm-ana",
      expiresOnTimestamp: START + HOUR,
    });
    expect(drops).toBe(1);

    // The renewal runs the check again; a role without reads ends the reading.
    permissions = [{ actions: ["*/read"], notActions: ["Microsoft.Compute/*/read"] }];
    readers.onNotice({
      kind: "renewed",
      key: ana,
      userId: session("ana").userId,
      connectionId: AZURE_ID,
      identityName: "ana",
    });
    await flush();
    expect(asked).toHaveLength(2);
    expect(readers.reader(AZURE_ID)).toBeUndefined();
    expect(await credential.getToken(ARM_SCOPE)).toBeNull();
    expect(drops).toBe(2);
    expect(audit.map(({ type }) => type)).toEqual([
      "cloud-connection-reader-started",
      "cloud-connection-reader-stopped",
    ]);
  });

  it("does not qualify where the permission read fails", async () => {
    const { readers, connect } = setup({
      readSubscriptionPermissions: async () => {
        throw new Error("403");
      },
    });
    connect("ana", AZURE_ID, azureCredentials("arm-ana"));
    await flush();
    expect(readers.reader(AZURE_ID)).toBeUndefined();
  });
});

describe("QuickConnectReaders metrics token (task 13.7, design choice 9)", () => {
  it("gives the metrics token through tokenFor, and throws the refusal with the identity and code", async () => {
    let answer: VaultScopedToken = { outcome: "ok", token: "metrics-ana", expiresAt: START + HOUR };
    const scopes: string[] = [];
    const flow: VaultFlow = {
      tokenFor: async (_credentials, scope) => {
        scopes.push(scope);
        return answer;
      },
    };
    const { readers, connect } = setup(
      { readSubscriptionPermissions: async () => READER_ROLE },
      flow,
    );
    const credential = readers.azure(AZURE_ID);
    connect("ana", AZURE_ID, azureCredentials("arm-ana"), "ana@contoso.com");
    await flush();

    expect(await credential.getToken(AZURE_METRICS_SCOPE)).toEqual({
      token: "metrics-ana",
      expiresOnTimestamp: START + HOUR,
    });

    answer = {
      outcome: "failed",
      reason:
        "Getting a token failed at Microsoft Entra ID: AADSTS500011: The resource was not found.",
      error: "invalid_resource",
    };
    const refused = await credential.getToken(AZURE_METRICS_SCOPE).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(AzureMetricsTokenRefusedError);
    expect((refused as AzureMetricsTokenRefusedError).code).toBe("invalid_resource");
    expect((refused as Error).message).toBe(
      "Microsoft Entra ID issues no Azure Monitor metrics token to Rackwalk's app for ana@contoso.com. A Quick_Connect Cloud_Connection on Azure reads no Activity_Values.",
    );

    // Another failure is no refusal: the credential gives no token.
    answer = {
      outcome: "failed",
      reason: "Getting a token failed: Microsoft Entra ID could not be reached.",
    };
    expect(await credential.getToken(AZURE_METRICS_SCOPE)).toBeNull();
    expect(scopes).toEqual([AZURE_METRICS_SCOPE, AZURE_METRICS_SCOPE, AZURE_METRICS_SCOPE]);
  });
});
