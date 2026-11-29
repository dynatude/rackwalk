import { describe, expect, it } from "vitest";
import {
  fillImpactTemplate,
  NOT_REPORTED,
  parseImpactTemplate,
  printImpactTemplate,
} from "./operations.js";

describe("parseImpactTemplate", () => {
  it("splits text and the three placeholder forms", () => {
    expect(parseImpactTemplate("Port {target.mac} of {entity.name} on {groupEntities}.")).toEqual([
      { kind: "text", text: "Port " },
      { kind: "target", field: "mac" },
      { kind: "text", text: " of " },
      { kind: "entity", field: "name" },
      { kind: "text", text: " on " },
      { kind: "groupEntities" },
      { kind: "text", text: "." },
    ]);
  });

  it("parses a fixed statement as one text part", () => {
    expect(parseImpactTemplate("The provider stops placing new VMs on the Host.")).toEqual([
      { kind: "text", text: "The provider stops placing new VMs on the Host." },
    ]);
    expect(parseImpactTemplate("")).toEqual([]);
  });

  it.each([
    "{unknown}",
    "{target.}",
    "{target}",
    "{}",
    "Stray { brace",
    "Stray } brace",
    "{target.{mac}}",
  ])("rejects %j", (template) => {
    expect(parseImpactTemplate(template)).toBeUndefined();
  });

  it("prints the parsed parts back as the original text", () => {
    const template = "{groupEntities}{target.a}x{entity.b}";
    const parts = parseImpactTemplate(template);
    expect(parts).toBeDefined();
    expect(printImpactTemplate(parts ?? [])).toBe(template);
  });
});

describe("fillImpactTemplate", () => {
  const parts = parseImpactTemplate(
    "Interface {target.address} of {entity.name} on {groupEntities} ({target.tags}).",
  );

  it("replaces each placeholder with the value from the hall data", () => {
    expect(
      fillImpactTemplate(parts ?? [], {
        target: { address: "10.0.0.5", tags: ["a", 2, true] },
        entity: { name: "vm-1" },
        groupEntities: ["net-a", "net-b"],
      }),
    ).toBe("Interface 10.0.0.5 of vm-1 on net-a, net-b (a, 2, true).");
  });

  it('shows "not reported" for absent fields, empty lists, and no Group_Entities (Req 4.9)', () => {
    expect(fillImpactTemplate(parts ?? [], { target: { tags: [] }, groupEntities: [] })).toBe(
      `Interface ${NOT_REPORTED} of ${NOT_REPORTED} on ${NOT_REPORTED} (${NOT_REPORTED}).`,
    );
  });

  it("never reads a prototype property as a field", () => {
    const constructorParts = parseImpactTemplate("{target.constructor}");
    expect(fillImpactTemplate(constructorParts ?? [], { target: {}, groupEntities: [] })).toBe(
      NOT_REPORTED,
    );
  });

  it("keeps falsy values", () => {
    const falsy = parseImpactTemplate("{target.n}/{target.b}/{target.s}|");
    expect(
      fillImpactTemplate(falsy ?? [], { target: { n: 0, b: false, s: "" }, groupEntities: [] }),
    ).toBe("0/false/|");
  });
});
