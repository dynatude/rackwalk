import { createHash } from "node:crypto";
import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { SecretValue } from "../../config/secrets.js";
import { assumeRoleInput, roleSessionName } from "./assume-role-input.js";

const ROLE_ARN = "arn:aws:iam::444455556666:role/Reader";
const EXTERNAL_ID = "Zk3v9QJ8pXbW2mT5nR7yL1cA4dF6hG0sK-uE_oI8qVw";
const STS_NAME = /^[\w+=,.@-]{2,64}$/;

const id = (value: string): ConnectionId => value as ConnectionId;
const hash12 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);

describe("roleSessionName", () => {
  it("keeps a UUID identifier", () => {
    const uuid = "5f0c2b1e-8d4a-4c3b-9e2f-1a2b3c4d5e6f";
    expect(roleSessionName(uuid)).toBe(`rackwalk-${uuid}`);
  });

  it("keeps aws-demo", () => {
    expect(roleSessionName("aws-demo")).toBe("rackwalk-aws-demo");
  });

  it("replaces the characters that STS does not accept and adds the hash", () => {
    const name = roleSessionName("my aws demo");
    expect(name).toBe(`rackwalk-my-aws-demo-${hash12("my aws demo")}`);
    expect(name).toMatch(STS_NAME);
  });

  it("shortens a 100-character identifier to 42 characters and the hash", () => {
    const long = "a".repeat(100);
    const name = roleSessionName(long);
    expect(name).toBe(`rackwalk-${"a".repeat(42)}-${hash12(long)}`);
    expect(name).toHaveLength(64);
    expect(name).toMatch(STS_NAME);
  });
});

describe("assumeRoleInput", () => {
  it("gives a saved Cloud_Connection the deployment's ExternalId and its session name", () => {
    const uuid = "5f0c2b1e-8d4a-4c3b-9e2f-1a2b3c4d5e6f";
    const input = assumeRoleInput(
      { kind: "saved", id: id(uuid) },
      { roleArn: new SecretValue(ROLE_ARN) },
      () => EXTERNAL_ID,
    );
    expect(input).toEqual({
      RoleArn: ROLE_ARN,
      RoleSessionName: `rackwalk-${uuid}`,
      ExternalId: EXTERNAL_ID,
    });
  });

  it("keeps the input of a configured Cloud_Connection without externalId", () => {
    let asked = false;
    const input = assumeRoleInput(
      { kind: "configured", id: id("aws-demo") },
      { roleArn: new SecretValue(ROLE_ARN) },
      () => {
        asked = true;
        return EXTERNAL_ID;
      },
    );
    expect(input).toStrictEqual({ RoleArn: ROLE_ARN, RoleSessionName: "rackwalk-read" });
    expect(asked).toBe(false);
  });

  it("sends the externalId Secret_Reference of a configured Cloud_Connection", () => {
    const input = assumeRoleInput(
      { kind: "configured", id: id("aws-demo") },
      { roleArn: new SecretValue(ROLE_ARN), externalId: new SecretValue("partner-42") },
      undefined,
    );
    expect(input).toStrictEqual({
      RoleArn: ROLE_ARN,
      RoleSessionName: "rackwalk-read",
      ExternalId: "partner-42",
    });
  });

  it("gives no input without a roleArn", () => {
    const values = { accessKeyId: new SecretValue("AKIA"), secretAccessKey: new SecretValue("s") };
    expect(assumeRoleInput({ kind: "saved", id: id("x1") }, values, () => EXTERNAL_ID)).toBe(
      undefined,
    );
  });
});
