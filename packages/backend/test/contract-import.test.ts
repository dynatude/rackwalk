import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as contract from "@rackwalk/contract";
import { describe, expect, it } from "vitest";

const contractPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../contract");

describe("@rackwalk/contract import", () => {
  it("loads the contract module", () => {
    expect(contract).toBeTypeOf("object");
  });

  it("resolves to the build output of the local workspace package", () => {
    const resolved = createRequire(import.meta.url).resolve("@rackwalk/contract");
    expect(relative(contractPackageDir, resolved)).toBe(join("dist", "index.js"));
  });
});
