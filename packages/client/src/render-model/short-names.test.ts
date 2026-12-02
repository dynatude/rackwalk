import type { DataHallId, RackId, RowId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { shortRackName, shortRowName } from "./short-names.js";

const hall = "sim-private:sim-region-1" as DataHallId;

describe("shortRackName", () => {
  it("drops the Data_Hall identifier and its separator", () => {
    expect(shortRackName("sim-private:sim-region-1/row-2/rack-12" as RackId, hall)).toBe(
      "row-2/rack-12",
    );
  });

  it("keeps an identifier of another Data_Hall whole", () => {
    const other = "sim-private:sim-region-2/row-2/rack-12" as RackId;
    expect(shortRackName(other, hall)).toBe(other);
  });

  it("keeps an identifier whose Data_Hall prefix lacks the separator whole", () => {
    const longer = "sim-private:sim-region-10/row-1/rack-1" as RackId;
    expect(shortRackName(longer, hall)).toBe(longer);
  });
});

describe("shortRowName", () => {
  it("drops the Data_Hall identifier and its separator", () => {
    expect(shortRowName("sim-private:sim-region-1/row-2" as RowId, hall)).toBe("row-2");
  });

  it("keeps an identifier of another Data_Hall whole", () => {
    const other = "aws-prod:eu-west-1/row-2" as RowId;
    expect(shortRowName(other, hall)).toBe(other);
  });
});
