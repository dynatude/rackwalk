// Unit tests of the AWS operation client and the AWS Operation error classification
// (vm-operations tasks.md, task 5.5; Req 6.1, 7.6, 7.7, 7.10; design.md, Error Handling).
import { StartInstancesCommand } from "@aws-sdk/client-ec2";
import { ProviderOperationError } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import {
  InvalidVmTargetError,
  OperationCredentialsError,
  SuspendedPowerOffError,
} from "../vm-operation-support.js";
import { classifyAwsOperationError } from "./client.js";
import { InvalidInterfaceTargetError } from "./interface-operations.js";
import { type AwsEc2OperationSdk, awsOperationClient } from "./operation-client.js";
import { AwsCloudCredentials } from "./sign-in-flow.js";

const SECRET = "role-secret-key";

const IDENTITY = new AwsCloudCredentials({
  region: "us-east-1",
  accountId: "123456789012",
  roleName: "Operator",
  roleCredentials: {
    accessKeyId: "ASIAROLE",
    secretAccessKey: SECRET,
    sessionToken: "session",
    expiration: 2_000_000_000_000,
  },
});

/** An EC2 SDK error as the SDK raises it: the code as `name`, with `$metadata`. */
function ec2Error(code: string): Error {
  return Object.assign(new Error(`${code}: detail ${SECRET}`), { name: code, $metadata: {} });
}

describe("awsOperationClient", () => {
  it("signs each request with the Cloud_Identity's role credentials in the request's Region", async () => {
    const calls: { region: string; accessKeyId: string; destroyed: boolean }[] = [];
    const sdk: AwsEc2OperationSdk = (region, credentials) => {
      const call = { region, accessKeyId: credentials.accessKeyId, destroyed: false };
      calls.push(call);
      return {
        send: () => Promise.resolve({ $metadata: { requestId: "req-1" } }),
        destroy: () => {
          call.destroyed = true;
        },
      };
    };
    const client = awsOperationClient(IDENTITY, sdk);
    const output = await client.send(
      "eu-west-1",
      new StartInstancesCommand({ InstanceIds: ["i-1"] }),
    );
    expect(output.$metadata?.requestId).toBe("req-1");
    expect(calls).toEqual([{ region: "eu-west-1", accessKeyId: "ASIAROLE", destroyed: true }]);
  });

  it("refuses credentials that are no AWS Cloud_Identity", () => {
    expect(() => awsOperationClient(new CloudCredentials({ token: "x" }))).toThrow(
      OperationCredentialsError,
    );
    expect(() => awsOperationClient({ reveal: () => ({}) })).toThrow(OperationCredentialsError);
  });
});

describe("classifyAwsOperationError", () => {
  it("follows the Error Handling table for each listed code", () => {
    const table: [string, string][] = [
      ["AuthFailure", "Authentication"],
      ["ExpiredToken", "Authentication"],
      ["RequestExpired", "Authentication"],
      ["UnauthorizedOperation", "Authorization"],
      ["InvalidInstanceID.NotFound", "Not_Found"],
      ["InvalidInstanceID.Malformed", "Not_Found"],
      ["IncorrectInstanceState", "Conflict"],
      ["RequestLimitExceeded", "Rate_Limited"],
      ["Throttling", "Rate_Limited"],
      ["InternalError", "Provider_Error"],
    ];
    for (const [code, category] of table) {
      const classified = classifyAwsOperationError(ec2Error(code));
      expect(classified.category, code).toBe(category);
      expect(classified.message).toContain(code);
      expect(classified.message).not.toContain(SECRET);
    }
  });

  it("classifies the entries' own errors and errors without an AWS answer", () => {
    expect(classifyAwsOperationError(new InvalidVmTargetError("AWS")).category).toBe("Not_Found");
    expect(classifyAwsOperationError(new SuspendedPowerOffError()).category).toBe("Conflict");
    expect(classifyAwsOperationError(new OperationCredentialsError("AWS")).category).toBe(
      "Authentication",
    );
    expect(classifyAwsOperationError(new Error(`socket ${SECRET}`))).toEqual({
      category: "Provider_Error",
      message: "AWS did not answer the Operation request",
    });
  });

  it("passes the category and message of a ProviderOperationError through", () => {
    const message = "The earlier traffic rules of the Virtual_Interface are not recorded.";
    expect(classifyAwsOperationError(new ProviderOperationError("Conflict", message))).toEqual({
      category: "Conflict",
      message,
    });
    expect(classifyAwsOperationError(new InvalidInterfaceTargetError())).toEqual({
      category: "Not_Found",
      message: "The target of the Operation is no AWS network interface.",
    });
  });
});
