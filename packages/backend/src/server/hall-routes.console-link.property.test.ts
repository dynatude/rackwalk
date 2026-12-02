// Property 29 of the hall-polish design: Console_Links are allowlisted or absent (Req 19.6, 19.12).
//
// Each generated request goes through `consoleLinkResponse`, the builder call of the Console_Link
// route, with a Cloud_Adapter whose builder returns the generated address and a records sink that
// records each refused address and hands it on to a real `ConsoleLinkRecords`. The oracle below
// states the rules of Requirement 19, criterion 6 on its own, without `allowedConsoleLink`: it
// reads the address as written, so the scheme must be written `https://`, the text up to the
// first `/`, `?`, or `#` after it must be exactly an allowed host (no user information, no `:`
// of a port, no other spelling), and the address must hold no whitespace or control character,
// which a URL parser drops or encodes so that the opened address would differ from the checked
// one. It then checks with the WHATWG URL parser that the address parses to that host with the
// `https:` scheme and no user name, password, or port.
import type { KindName, ProductionAdapterType } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbConsoleLinkCase } from "../../test/support/arb/console-link.js";
import { ConsoleLinkRecords, type RefusedConsoleLink } from "../administration/records.js";
import { consoleLinkResponse } from "./hall-routes.js";

/** Whether the address meets the rules of Requirement 19, criterion 6 (file header). */
function oracleAllows(
  address: string,
  adapterType: ProductionAdapterType,
  region: string,
): boolean {
  for (const character of address) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
  }
  const scheme = "https://";
  if (!address.startsWith(scheme)) return false;
  const afterScheme = address.slice(scheme.length);
  const end = afterScheme.search(/[/?#]/);
  const authority = end === -1 ? afterScheme : afterScheme.slice(0, end);
  const hosts =
    adapterType === "aws"
      ? ["console.aws.amazon.com", `${region}.console.aws.amazon.com`]
      : ["portal.azure.com"];
  if (!hosts.includes(authority)) return false;
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.port === "" &&
    parsed.hostname === authority
  );
}

describe("consoleLinkResponse", () => {
  // Feature: hall-polish, Property 29: Console_Links are allowlisted or absent
  it("returns only addresses within the rules, and records each address outside them", () => {
    /** **Validates: Requirements 19.6, 19.12** */
    let accepted = 0;
    let refused = 0;
    fc.assert(
      fc.property(arbConsoleLinkCase, ({ connectionId, adapterType, calls }) => {
        const records = new ConsoleLinkRecords();
        const recorded: RefusedConsoleLink[] = [];
        const sink = {
          record(refusedLink: RefusedConsoleLink): void {
            recorded.push(refusedLink);
            records.record(refusedLink);
          },
        };
        /** The refused requests per kind: their count and the most recent one. */
        const refusedByKind = new Map<KindName, { count: number; last: (typeof calls)[number] }>();

        for (const call of calls) {
          const built: unknown[] = [];
          const before = recorded.length;
          const response = consoleLinkResponse({
            connectionId,
            adapterType,
            itemKey: call.itemKey,
            target: call.target,
            adapter: {
              consoleLink: (target) => {
                built.push(target);
                return call.address;
              },
            },
            records: sink,
            now: call.now,
          });

          // The builder is called once, with the item's target.
          expect(built).toEqual([call.target]);

          if (oracleAllows(call.address, adapterType, call.target.region)) {
            accepted += 1;
            expect(response).toEqual({
              consoleLink: { address: call.address, adapterType, region: call.target.region },
            });
            expect(recorded.length).toBe(before);
          } else {
            refused += 1;
            expect(response).toEqual({ consoleLink: null });
            expect(recorded.slice(before)).toEqual([
              {
                connectionId,
                itemKey: call.itemKey,
                itemKind: call.target.kind,
                adapterType,
                region: call.target.region,
                address: call.address,
                at: call.now,
              },
            ]);
            const entry = refusedByKind.get(call.target.kind);
            refusedByKind.set(call.target.kind, { count: (entry?.count ?? 0) + 1, last: call });
          }
        }

        // The records for Administrators hold one record per kind with a refused address, with
        // the count of refused addresses and the most recent item.
        const problems = records.recordedProblems(connectionId);
        expect(
          problems.map((problem) => ({
            kind: problem.kind,
            connectionId: problem.connectionId,
            itemKind: problem.itemKind,
            itemKey: problem.itemKey,
            adapterType: problem.adapterType,
            region: problem.region,
            count: problem.count,
            at: problem.at,
          })),
        ).toEqual(
          [...refusedByKind].map(([itemKind, { count, last }]) => ({
            kind: "console-link-refused",
            connectionId,
            itemKind,
            itemKey: last.itemKey,
            adapterType,
            region: last.target.region,
            count,
            at: last.now,
          })),
        );
      }),
      { numRuns: 300 },
    );
    // Both outcomes were exercised.
    expect(accepted).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });
});
