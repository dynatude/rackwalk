import { describe, expect, it } from "vitest";
import {
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
  CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
  type CloudIdentitiesMessage,
  type CloudSignInProgressMessage,
  type CloudSignInResultMessage,
} from "./access.js";
import { COMPUTE_KINDS, hostKeyOf, isVm } from "./inventory.js";
import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  ItemKey,
  KindName,
  OperationName,
  ProviderId,
} from "./keys.js";
import {
  OPERATION_UPDATE_MESSAGE_TYPE,
  type OperationId,
  type OperationUpdateMessage,
} from "./operations.js";
import {
  type AssociationRel,
  decodeSearchCursor,
  encodeSearchCursor,
  HALL_DATA_ROUTES,
  hostKeyIn,
  isCloudIdentitiesMessage,
  isCloudSignInProgressMessage,
  isCloudSignInResultMessage,
  isOpenDataHallsAck,
  isOperationUpdateMessage,
  layoutAndStatePath,
  MAX_DATA_HALL_ID_LENGTH,
  MAX_OPEN_DATA_HALLS,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  openDataHallsMessageSchema,
  type SearchCursor,
  type StateSyncServerMessage,
  type WireEntity,
} from "./wire.js";

const entityKey = (key: string) => key as EntityKey;
const itemKey = (key: string) => key as ItemKey;
const dataHallId = (id: string) => id as DataHallId;

const vmKey = entityKey("sim:vm-1");
const hostKey = entityKey("sim:host-1");

const hosting = (holder: ItemKey, otherEnd: ItemKey): AssociationRel => ({
  associationKind: COMPUTE_KINDS.hostingAssociation,
  keys: [holder, otherEnd],
});

describe("hostKeyIn", () => {
  it("returns the Host of the Hosting_Association entry with the VM at the holder end", () => {
    const associations = [
      hosting(entityKey("sim:vm-2"), entityKey("sim:host-2")),
      hosting(vmKey, hostKey),
    ];
    expect(hostKeyIn(associations, vmKey)).toBe(hostKey);
  });

  it("returns undefined where no Host is reported for the VM", () => {
    expect(hostKeyIn([], vmKey)).toBeUndefined();
    expect(hostKeyIn([hosting(entityKey("sim:vm-2"), hostKey)], vmKey)).toBeUndefined();
  });

  it("reads only the holder end of Hosting_Association entries", () => {
    const uplink: AssociationRel = {
      associationKind: "Uplink" as KindName,
      keys: [vmKey, itemKey("sim:switch-1")],
    };
    // An entry of another pair Association_Kind with the VM as holder names no Host, and neither
    // does an entry that has the VM's key at the other end.
    expect(hostKeyIn([uplink, hosting(hostKey, vmKey)], vmKey)).toBeUndefined();
  });

  it("finds the Host that hostKeyOf cannot find in a wire record", () => {
    const record: WireEntity = {
      key: vmKey,
      providerId: "vm-1" as ProviderId,
      kind: COMPUTE_KINDS.vm,
      name: "web-1",
      region: "region-1",
      availabilityZone: "zone-a",
      healthSignals: [{ name: "status", value: "ok", reportedAt: 1 }],
      fields: {
        powerState: "Running",
        vcpuCount: 2,
        memoryBytes: 4_294_967_296,
        ipAddresses: ["10.0.0.5"],
        lastPowerChange: 0,
      },
    };
    expect(isVm(record)).toBe(true);
    if (isVm(record)) {
      expect(hostKeyOf(record)).toBeUndefined();
    }
    expect(hostKeyIn([hosting(vmKey, hostKey)], record.key)).toBe(hostKey);
  });
});

describe("openDataHallsMessageSchema", () => {
  const message = (dataHalls: unknown) => ({ type: OPEN_DATA_HALLS_MESSAGE_TYPE, dataHalls });

  it("accepts the open Data_Halls, including none", () => {
    const ids = ["sim:region-1", "my%3Aconn:eu-west-1"];
    expect(openDataHallsMessageSchema.parse(message(ids))).toEqual(message(ids));
    expect(openDataHallsMessageSchema.parse(message([]))).toEqual(message([]));
  });

  it("accepts the longest identifier and the most Data_Halls", () => {
    const longest = "a".repeat(MAX_DATA_HALL_ID_LENGTH);
    const most = Array.from({ length: MAX_OPEN_DATA_HALLS }, (_, index) => `sim:region-${index}`);
    expect(openDataHallsMessageSchema.safeParse(message([longest])).success).toBe(true);
    expect(openDataHallsMessageSchema.safeParse(message(most)).success).toBe(true);
  });

  it.each([
    ["a value that is no object", "open-data-halls"],
    ["null", null],
    ["another message type", { type: "close-data-halls", dataHalls: [] }],
    ["a missing type", { dataHalls: [] }],
    ["a missing list", { type: OPEN_DATA_HALLS_MESSAGE_TYPE }],
    ["a list that is no array", message("sim:region-1")],
    ["an identifier that is no string", message([42])],
    ["an empty identifier", message([""])],
    ["an identifier that is too long", message(["a".repeat(MAX_DATA_HALL_ID_LENGTH + 1)])],
    ["too many Data_Halls", message(Array.from({ length: MAX_OPEN_DATA_HALLS + 1 }, () => "x"))],
    ["an undeclared property", { ...message([]), subscribeAll: true }],
  ])("rejects %s", (_label, value) => {
    expect(openDataHallsMessageSchema.safeParse(value).success).toBe(false);
  });
});

describe("layoutAndStatePath", () => {
  it("puts the encoded identifier after the Data_Hall list route", () => {
    const id = dataHallId("my%3Aconn/x:eu-west-1");
    const path = layoutAndStatePath(id);
    const prefix = `${HALL_DATA_ROUTES.dataHallList}/`;
    expect(path.startsWith(prefix)).toBe(true);
    const segment = path.slice(prefix.length);
    expect(segment).not.toMatch(/[:/]/);
    expect(decodeURIComponent(segment)).toBe(id);
  });

  it("matches the Layout and state route", () => {
    expect(HALL_DATA_ROUTES.layoutAndState).toBe(`${HALL_DATA_ROUTES.dataHallList}/:dataHallId`);
  });
});

describe("search cursor encoding", () => {
  const cursor: SearchCursor = {
    equalsTerm: false,
    inCurrentDataHall: true,
    name: 'web-1 "edge" é',
    providerId: "i-0abc",
    key: entityKey("sim:vm-1"),
  };

  it("decodes what it encodes, also after the query string round trip", () => {
    expect(decodeSearchCursor(encodeSearchCursor(cursor))).toEqual(cursor);
    const parameter = encodeURIComponent(encodeSearchCursor(cursor));
    expect(parameter).not.toMatch(/[&=#?]/);
    expect(decodeSearchCursor(decodeURIComponent(parameter))).toEqual(cursor);
  });

  it("keeps folded empty names and identifiers", () => {
    const empty: SearchCursor = { ...cursor, name: "", providerId: "" };
    expect(decodeSearchCursor(encodeSearchCursor(empty))).toEqual(empty);
  });

  it("keeps a name with a lone surrogate through the query string round trip", () => {
    const lone: SearchCursor = { ...cursor, name: "a\uD800b" };
    const parameter = encodeURIComponent(encodeSearchCursor(lone));
    expect(decodeSearchCursor(decodeURIComponent(parameter))).toEqual(lone);
  });

  it("writes the same text whatever the property order, and only the declared properties", () => {
    const reordered: SearchCursor = {
      key: cursor.key,
      providerId: cursor.providerId,
      name: cursor.name,
      inCurrentDataHall: cursor.inCurrentDataHall,
      equalsTerm: cursor.equalsTerm,
    };
    const widened = { ...cursor, offset: 100 } as SearchCursor;
    expect(encodeSearchCursor(reordered)).toBe(encodeSearchCursor(cursor));
    expect(encodeSearchCursor(widened)).toBe(encodeSearchCursor(cursor));
  });

  it.each([
    ["text that is no JSON", "{"],
    ["an empty text", ""],
    ["JSON that is no object", "42"],
    ["a JSON array", "[]"],
    ["null", "null"],
    ["a key that is no string", JSON.stringify({ ...cursor, key: 7 })],
    ["a missing property", JSON.stringify({ ...cursor, key: undefined })],
    ["an empty key", JSON.stringify({ ...cursor, key: "" })],
    ["a flag that is no boolean", JSON.stringify({ ...cursor, equalsTerm: "true" })],
    ["a name that is no string", JSON.stringify({ ...cursor, name: 1 })],
    ["an undeclared property", JSON.stringify({ ...cursor, offset: 100 })],
  ])("rejects %s without throwing", (_label, text) => {
    expect(decodeSearchCursor(text)).toBeUndefined();
  });
});

describe("server message type guards", () => {
  const connectionId = "sim-1" as ConnectionId;
  const update: StateSyncServerMessage = { connectionId, parts: [] };
  const ack: StateSyncServerMessage = {
    type: OPEN_DATA_HALLS_ACK_TYPE,
    dataHalls: [dataHallId("sim-1:region-1")],
  };
  const identities: CloudIdentitiesMessage = {
    type: CLOUD_IDENTITIES_MESSAGE_TYPE,
    identities: [
      {
        connectionId,
        connectionName: "Demo",
        signIn: { method: "simulated", displayName: "Simulated sign-in" },
        state: "connected",
        identityName: "Simulated identity of Ana Ruiz",
      },
      { connectionId: "aws-1" as ConnectionId, connectionName: "AWS", signIn: null, state: "none" },
    ],
  };
  const connected: CloudSignInResultMessage = {
    type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
    connectionId,
    outcome: "connected",
  };
  const failed: CloudSignInResultMessage = {
    type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
    connectionId,
    outcome: "failed",
    reason: "The User cancelled the sign-in.",
  };
  const draftConnected: CloudSignInResultMessage = {
    type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
    draftId: "draft-1",
    outcome: "connected",
    selectionLabel: "ReadOnly in AWS account 123456789012",
  };
  const consentFailed: CloudSignInResultMessage = {
    type: CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
    connectionId,
    outcome: "failed",
    reason: "The tenant requires admin consent.",
    adminConsentUrl: "https://login.microsoftonline.com/tenant-1/adminconsent?client_id=app-1",
  };
  const approve: CloudSignInProgressMessage = {
    type: CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
    connectionId,
    stage: "approve",
    userCode: "ABCD-EFGH",
    expiresAt: 1_600_000,
  };
  const choose: CloudSignInProgressMessage = {
    type: CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
    draftId: "draft-1",
    stage: "choose",
    pendingId: "pending-1",
    choices: [
      { id: "123456789012", label: "Production (123456789012)" },
      { id: "210987654321", label: "Staging (210987654321)" },
    ],
  };
  const operationUpdate: OperationUpdateMessage = {
    type: OPERATION_UPDATE_MESSAGE_TYPE,
    operation: {
      id: "op-1" as OperationId,
      operation: "Power_On" as OperationName,
      target: {
        key: entityKey("sim-1:VM:vm-1"),
        kind: COMPUTE_KINDS.vm,
        name: "vm-1",
        connectionId,
        dataHall: dataHallId("sim-1:region-1"),
      },
      status: "Submitted",
      submittedAt: 1_000,
    },
  };

  it("isCloudIdentitiesMessage accepts its message and rejects the other server messages", () => {
    expect(isCloudIdentitiesMessage(identities)).toBe(true);
    expect(isCloudIdentitiesMessage({ ...identities, identities: [] })).toBe(true);
    for (const other of [update, ack, connected, failed]) {
      expect(isCloudIdentitiesMessage(other)).toBe(false);
    }
  });

  it("isCloudSignInResultMessage accepts its messages and rejects the other server messages", () => {
    expect(isCloudSignInResultMessage(connected)).toBe(true);
    expect(isCloudSignInResultMessage(failed)).toBe(true);
    expect(isCloudSignInResultMessage(draftConnected)).toBe(true);
    expect(isCloudSignInResultMessage(consentFailed)).toBe(true);
    for (const other of [update, ack, identities, approve, choose]) {
      expect(isCloudSignInResultMessage(other)).toBe(false);
    }
  });

  it("isCloudSignInResultMessage keeps the draft target and the new fields through a JSON round trip", () => {
    for (const message of [draftConnected, consentFailed]) {
      const received = JSON.parse(JSON.stringify(message)) as StateSyncServerMessage;
      expect(isCloudSignInResultMessage(received)).toBe(true);
      expect(received).toEqual(message);
    }
    expect("connectionId" in draftConnected).toBe(false);
    expect("draftId" in consentFailed).toBe(false);
    // @ts-expect-error: a result names a Cloud_Connection or a ConnectionDraft, never both.
    const both: CloudSignInResultMessage = { ...consentFailed, draftId: "draft-1" };
    expect(both.type).toBe(CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE);
  });

  it("isCloudSignInProgressMessage accepts both stages and rejects the other server messages", () => {
    expect(isCloudSignInProgressMessage(approve)).toBe(true);
    expect(isCloudSignInProgressMessage(choose)).toBe(true);
    expect(
      isCloudSignInProgressMessage(JSON.parse(JSON.stringify(choose)) as StateSyncServerMessage),
    ).toBe(true);
    for (const other of [
      update,
      ack,
      identities,
      connected,
      failed,
      draftConnected,
      operationUpdate,
    ]) {
      expect(isCloudSignInProgressMessage(other)).toBe(false);
    }
    for (const message of [approve, choose]) {
      expect(isCloudIdentitiesMessage(message)).toBe(false);
      expect(isOpenDataHallsAck(message)).toBe(false);
      expect(isOperationUpdateMessage(message)).toBe(false);
    }
  });

  it("isOpenDataHallsAck rejects the session messages", () => {
    expect(isOpenDataHallsAck(ack)).toBe(true);
    for (const other of [update, identities, connected, failed, operationUpdate]) {
      expect(isOpenDataHallsAck(other)).toBe(false);
    }
  });

  it("isOperationUpdateMessage accepts its message and rejects the other server messages", () => {
    expect(isOperationUpdateMessage(operationUpdate)).toBe(true);
    expect(
      isOperationUpdateMessage(
        JSON.parse(JSON.stringify(operationUpdate)) as StateSyncServerMessage,
      ),
    ).toBe(true);
    for (const other of [update, ack, identities, connected, failed]) {
      expect(isOperationUpdateMessage(other)).toBe(false);
    }
    expect(isCloudIdentitiesMessage(operationUpdate)).toBe(false);
    expect(isCloudSignInResultMessage(operationUpdate)).toBe(false);
  });

  it("tell the messages apart after a JSON round trip", () => {
    const received = [update, ack, identities, connected].map(
      (message) => JSON.parse(JSON.stringify(message)) as StateSyncServerMessage,
    );
    expect(received.map(isCloudIdentitiesMessage)).toEqual([false, false, true, false]);
    expect(received.map(isCloudSignInResultMessage)).toEqual([false, false, false, true]);
  });
});
