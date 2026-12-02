import { describe, expect, it } from "vitest";
import { buildLeftOutCheck } from "./left-out-check.js";

describe("buildLeftOutCheck", () => {
  it("leaves out exactly the listed types, case-sensitive, untrimmed, without patterns", () => {
    const isLeftOut = buildLeftOutCheck(["AWS::EC2::Volume", "s3:*"]);
    expect(isLeftOut("AWS::EC2::Volume")).toBe(true);
    expect(isLeftOut("aws::ec2::volume")).toBe(false);
    expect(isLeftOut(" AWS::EC2::Volume")).toBe(false);
    expect(isLeftOut("s3:bucket")).toBe(false);
    expect(isLeftOut("s3:*")).toBe(true);
  });

  it("leaves out EC2:Volume only by that entry; a padded entry matches only itself", () => {
    expect(buildLeftOutCheck(["EC2:Volume"])("EC2:Volume")).toBe(true);
    expect(buildLeftOutCheck(["ec2:volume"])("EC2:Volume")).toBe(false);
    const padded = buildLeftOutCheck([" EC2:Volume "]);
    expect(padded("EC2:Volume")).toBe(false);
    expect(padded(" EC2:Volume")).toBe(false);
    expect(padded(" EC2:Volume ")).toBe(true);
  });

  it("leaves out nothing for an empty list", () => {
    expect(buildLeftOutCheck([])("AWS::EC2::Volume")).toBe(false);
  });
});
