// Sanity checks of the keyless-connections arbitraries (keyless-connections task 4.3). They check
// that the generated `connectionKinds` sections and admin requests pass the contract schemas, that
// the role ARNs and ExternalIds match their patterns, that identifiers inside and outside the STS
// session name pattern both occur, that device scenarios end at most once and only last, and that
// reader scenarios hold every event kind with times that never decrease. The properties of tasks 5
// to 19 are not here.
import {
  adminConnectionRequestSchema,
  backendConfigSchema,
  connectionKindsConfigSchema,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbAssumeRoleCase,
  arbAzurePermissions,
  arbConnectionKindsSection,
  arbDeploymentExternalId,
  arbDeviceScenario,
  arbExternalId,
  arbKeylessAdminRequest,
  arbReaderScenario,
  arbReaderTemplateUrl,
  arbRoleArn,
  DEPLOYMENT_EXTERNAL_ID_LENGTH,
  ROLE_ARN_PATTERN,
  STS_EXTERNAL_ID_PATTERN,
  STS_SESSION_NAME_PATTERN,
} from "./support/arb/keyless.js";

const SAMPLES = { numRuns: 300, seed: 4_303 };

function sample<T>(arb: fc.Arbitrary<T>): T[] {
  return fc.sample(arb, SAMPLES);
}

describe("keyless arbitraries", () => {
  it("gives connectionKinds sections that the schemas accept, with every part present and absent", () => {
    const sections = sample(arbConnectionKindsSection);
    for (const section of sections) {
      expect(connectionKindsConfigSchema.safeParse(section).success).toBe(true);
      expect(backendConfigSchema.safeParse({ connectionKinds: section }).success).toBe(true);
    }
    expect(sections.some((s) => s.storedKeys === "refused")).toBe(true);
    expect(sections.some((s) => s.aws !== undefined)).toBe(true);
    expect(sections.some((s) => s.azure?.entraApp !== undefined)).toBe(true);
    expect(sections.some((s) => Object.keys(s).length === 0)).toBe(true);
  });

  it("gives role ARNs, ExternalIds, and template URLs of the documented forms", () => {
    for (const arn of sample(arbRoleArn)) expect(arn).toMatch(ROLE_ARN_PATTERN);
    for (const id of sample(arbDeploymentExternalId)) {
      expect(id).toHaveLength(DEPLOYMENT_EXTERNAL_ID_LENGTH);
      expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
    }
    for (const id of sample(arbExternalId)) expect(id).toMatch(STS_EXTERNAL_ID_PATTERN);
    for (const { url, region } of sample(arbReaderTemplateUrl)) {
      expect(new URL(url).hostname).toContain(`s3.${region}.amazonaws.com`);
    }
  });

  it("gives identifiers inside and outside the session name pattern, of both origins", () => {
    const cases = sample(arbAssumeRoleCase);
    const fits = cases.map((c) => STS_SESSION_NAME_PATTERN.test(`rackwalk-${c.origin.id}`));
    expect(fits).toContain(true);
    expect(fits).toContain(false);
    expect(cases.some((c) => c.origin.kind === "saved")).toBe(true);
    expect(
      cases.some((c) => c.origin.kind === "configured" && c.origin.externalId !== undefined),
    ).toBe(true);
    expect(
      cases.some((c) => c.origin.kind === "configured" && c.origin.externalId === undefined),
    ).toBe(true);
  });

  it("gives device scenarios with at most one terminal answer, last", () => {
    const scenarios = sample(arbDeviceScenario);
    for (const { answers } of scenarios) {
      const terminal = answers.filter((a) => a.kind !== "pending" && a.kind !== "slow-down");
      expect(terminal.length).toBeLessThanOrEqual(1);
      if (terminal.length === 1) expect(answers.at(-1)).toBe(terminal[0]);
    }
    const ends = new Set(scenarios.map((s) => s.answers.at(-1)?.kind ?? "none"));
    for (const kind of ["token", "access-denied", "expired"]) expect(ends).toContain(kind);
    expect(scenarios.some((s) => s.expiresInSeconds > 600)).toBe(true);
  });

  it("gives reader scenarios with every event kind on both providers and ordered times", () => {
    const scenarios = sample(arbReaderScenario);
    const kinds = new Set(scenarios.flatMap((s) => s.events.map((e) => e.kind)));
    for (const kind of ["connect", "renew", "disconnect", "expire", "end-session"]) {
      expect(kinds).toContain(kind);
    }
    expect(new Set(scenarios.map((s) => s.target.adapterType))).toEqual(new Set(["aws", "azure"]));
    for (const { events, sessions } of scenarios) {
      events.forEach((event, i) => {
        expect(sessions).toContain(event.session);
        if (i > 0) expect(event.at).toBeGreaterThanOrEqual(events[i - 1]?.at ?? 0);
      });
    }
    expect(sample(arbAzurePermissions).some((p) => p.length === 0)).toBe(true);
  });

  it("gives admin requests of each Connection_Kind that the request schema accepts", () => {
    const cases = sample(arbKeylessAdminRequest());
    for (const c of cases) {
      const parsed = adminConnectionRequestSchema.safeParse(c.request);
      expect(parsed.success).toBe(true);
      expect(
        parsed.data && "connectionKind" in parsed.data
          ? (parsed.data.connectionKind ?? "stored-key")
          : "stored-key",
      ).toBe(c.connectionKind);
      if (c.connectionKind !== "stored-key") expect(c.holdsStoredKey).toBe(false);
    }
    const seen = new Set(cases.map((c) => `${c.request.adapterType}/${c.connectionKind}`));
    expect(seen.size).toBe(6);
    expect(cases.some((c) => c.holdsStoredKey)).toBe(true);
    expect(cases.some((c) => c.connectionKind === "stored-key" && !c.holdsStoredKey)).toBe(true);
  });
});
