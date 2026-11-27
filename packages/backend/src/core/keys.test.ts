import type { ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { componentKey, dataHallId, entityKey, linkKey, rackId, rowId } from "./keys.js";

const conn = (id: string) => id as ConnectionId;

/** The two parts of a key or DataHallId, split at the first unencoded `:`. */
function splitAtFirstColon(key: string): [string, string] {
  const at = key.indexOf(":");
  return [decodeURIComponent(key.slice(0, at)), key.slice(at + 1)];
}

describe("entityKey, componentKey, linkKey", () => {
  it("join the Cloud_Connection identifier and the provider identifier with `:`", () => {
    expect(entityKey(conn("sim-1"), "host-0001")).toBe("sim-1:host-0001");
    expect(componentKey(conn("sim-1"), "host-0001/vmnic0")).toBe("sim-1:host-0001/vmnic0");
    expect(linkKey(conn("sim-1"), "cable-17")).toBe("sim-1:cable-17");
  });

  it("encode `%` and `:` inside the Cloud_Connection identifier", () => {
    expect(entityKey(conn("a:b%c"), "vm-1")).toBe("a%3Ab%25c:vm-1");
    expect(entityKey(conn("%3A"), "vm-1")).toBe("%253A:vm-1");
  });

  it("leave a provider identifier with `:` unencoded, as AWS ARNs have", () => {
    const arn = "arn:aws:ec2:us-east-1:123456789012:instance/i-0abc";
    expect(entityKey(conn("aws-prod"), arn)).toBe(`aws-prod:${arn}`);
  });

  it("separate the two parts at the first unencoded `:`", () => {
    const key = entityKey(conn("x:y%z"), "p:q:r");
    expect(splitAtFirstColon(key)).toEqual(["x:y%z", "p:q:r"]);
  });

  it("give different keys for pairs that plain joining would confuse", () => {
    expect(entityKey(conn("a:b"), "c")).not.toBe(entityKey(conn("a"), "b:c"));
    expect(entityKey(conn("a%3A"), "x")).not.toBe(entityKey(conn("a:"), "x"));
  });
});

describe("dataHallId", () => {
  it("joins the encoded Cloud_Connection identifier and the unencoded Region name", () => {
    expect(dataHallId(conn("sim-1"), "us-east-1")).toBe("sim-1:us-east-1");
    expect(dataHallId(conn("a:b"), "c")).toBe("a%3Ab:c");
    expect(dataHallId(conn("a:b"), "c")).not.toBe(dataHallId(conn("a"), "b:c"));
  });
});

describe("rowId and rackId", () => {
  const hall = dataHallId(conn("sim-1"), "us-east-1");

  it("derive the same identifier from the same Data_Hall and creation positions", () => {
    expect(rowId(hall, 3)).toBe("sim-1:us-east-1/row-3");
    expect(rowId(hall, 3)).toBe(rowId(dataHallId(conn("sim-1"), "us-east-1"), 3));
    expect(rackId(rowId(hall, 3), 12)).toBe("sim-1:us-east-1/row-3/rack-12");
  });

  it("derive different identifiers for different Data_Halls or positions", () => {
    const other = dataHallId(conn("sim-1"), "us-west-2");
    expect(rowId(hall, 1)).not.toBe(rowId(hall, 2));
    expect(rowId(hall, 1)).not.toBe(rowId(other, 1));
    expect(rackId(rowId(hall, 1), 2)).not.toBe(rackId(rowId(hall, 2), 1));
    expect(rackId(rowId(hall, 1), 1)).not.toBe(rackId(rowId(other, 1), 1));
  });

  it("keep identifiers apart when the Region name holds `/`", () => {
    const slashed = dataHallId(conn("sim-1"), "us-east-1/row-1");
    expect(rowId(slashed, 2)).toBe("sim-1:us-east-1/row-1/row-2");
    expect(rowId(slashed, 1)).not.toBe(rackId(rowId(hall, 1), 1));
    expect(rowId(hall, 1)).not.toBe(rackId(rowId(hall, 1), 1));
  });

  it("reject a position that is not a whole number from 1", () => {
    for (const position of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => rowId(hall, position)).toThrow(RangeError);
      expect(() => rackId(rowId(hall, 1), position)).toThrow(RangeError);
    }
  });
});
