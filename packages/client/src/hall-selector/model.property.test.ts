// Feature: hall-view, Property 4: Hall_Selector lists every Data_Hall, grouped by
// Cloud_Connection.
// For all Data_Hall lists, the Hall_Selector model contains exactly the Data_Halls of the list,
// each under its Cloud_Connection, with no Data_Hall omitted or duplicated, and the grouping places
// two Data_Halls together exactly when they share a Cloud_Connection identifier.
//
// **Validates: Requirements 1.7**
//
// The test generates a Data_Hall list response and builds the list state with
// `fromDataHallListResponse`, as the client does. Cloud_Connection names come from a pool smaller
// than the number of Cloud_Connections, so two Cloud_Connections often share a name and must still
// form two groups. Region names come from a small pool too, so a Data_Hall is sometimes listed
// twice; the list state keeps its last listing, and the model must show that Data_Hall once. A
// summary sometimes carries a stale Cloud_Connection name, as while a rename reaches the
// summaries one by one; the group's name must then be one of the names its summaries carry.
import type {
  ConnectionId,
  DataHallId,
  DataHallListResponse,
  DataHallSummary,
  HealthState,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fromDataHallListResponse } from "../state/data-hall-list.js";
import { groupDataHalls } from "./model.js";

const NUM_RUNS = 200;

const HEALTH_STATES: readonly HealthState[] = ["Healthy", "Degraded", "Critical", "Unknown"];
const CONNECTION_NAMES = ["Production", "Staging", ""];
const REGION_NAMES = ["eu-west-1", "us-east-1", "westeurope", "Region B", "region-a"];

interface ListingSpec {
  connection: number;
  region: string;
  health: HealthState;
  staleName: string | null;
}

const listingArb: fc.Arbitrary<ListingSpec> = fc.record({
  connection: fc.nat({ max: 5 }),
  region: fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...REGION_NAMES) },
    { weight: 1, arbitrary: fc.string({ maxLength: 6 }) },
  ),
  health: fc.constantFrom(...HEALTH_STATES),
  staleName: fc.option(fc.constantFrom(...CONNECTION_NAMES, "Old name"), { freq: 5 }),
});

const responseArb: fc.Arbitrary<DataHallListResponse> = fc
  .record({
    names: fc.array(fc.constantFrom(...CONNECTION_NAMES), { minLength: 6, maxLength: 6 }),
    listings: fc.array(listingArb, { maxLength: 25 }),
  })
  .map(({ names, listings }) => ({
    dataHalls: listings.map((listing): DataHallSummary => {
      const connectionId = `conn-${listing.connection}` as ConnectionId;
      return {
        id: `${connectionId}:${listing.region}` as DataHallId,
        regionName: listing.region,
        connectionId,
        connectionName: listing.staleName ?? names[listing.connection] ?? "",
        health: listing.health,
      };
    }),
    extensions: [],
  }));

describe("Property 4: Hall_Selector lists every Data_Hall, grouped by Cloud_Connection", () => {
  it("lists each Data_Hall of the list once, under its own Cloud_Connection's group", () => {
    fc.assert(
      fc.property(responseArb, (response) => {
        const list = fromDataHallListResponse(response);
        const groups = groupDataHalls(list);

        // No Data_Hall omitted or duplicated, and nothing that the list does not hold.
        const listed = groups.flatMap((group) => group.dataHalls.map((entry) => entry.id));
        expect(listed).toHaveLength(list.dataHalls.size);
        expect(new Set(listed)).toEqual(new Set(list.dataHalls.keys()));

        // One group per Cloud_Connection identifier, so two Data_Halls share a group exactly when
        // they share a Cloud_Connection identifier, whatever the Cloud_Connection names.
        const groupIds = groups.map((group) => group.connectionId);
        expect(new Set(groupIds).size).toBe(groupIds.length);
        expect(new Set(groupIds)).toEqual(
          new Set([...list.dataHalls.values()].map((summary) => summary.connectionId)),
        );

        for (const group of groups) {
          expect(group.dataHalls.length).toBeGreaterThan(0);
          const names = new Set<string>();
          for (const entry of group.dataHalls) {
            const summary = list.dataHalls.get(entry.id);
            expect(summary).toBeDefined();
            if (summary === undefined) continue;
            // Each entry sits under its own Cloud_Connection and shows the listing the list keeps.
            expect(group.connectionId).toBe(summary.connectionId);
            expect(entry.regionName).toBe(summary.regionName);
            expect(entry.health).toBe(summary.health);
            names.add(summary.connectionName);
          }
          expect(names.has(group.connectionName)).toBe(true);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
