import type {
  CloudConnectionStatus,
  ConnectionId,
  DataHallId,
  DataHallSummary,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type DataHallListState, fromDataHallListResponse } from "../state/data-hall-list.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  AWAITING_FIRST_REFRESH,
  bannerModel,
  bannersOf,
  lastRefreshText,
  statusesOf,
} from "./banners.js";

const A = "conn-a" as ConnectionId;
const B = "conn-b" as ConnectionId;
const C = "conn-c" as ConnectionId;
const NOW = 10_000_000;

function summary(connectionId: ConnectionId, name: string, region: string): DataHallSummary {
  return {
    id: `${connectionId}:${region}` as DataHallId,
    regionName: region,
    connectionId,
    connectionName: name,
    health: "Healthy",
  };
}

const list: DataHallListState = fromDataHallListResponse({
  dataHalls: [
    summary(A, "Lab", "r2"),
    summary(A, "Lab", "r1"),
    summary(B, "Azure prod", "westeurope"),
  ],
  extensions: [],
});

function status(extra: Partial<CloudConnectionStatus> = {}): CloudConnectionStatus {
  return {
    lastSuccessfulRefresh: NOW - 1_000,
    refreshInterval: 30_000,
    readRequestsFailing: false,
    unavailable: false,
    ...extra,
  };
}

describe("bannerModel in the No_Reader state", () => {
  it("shows the Stale_Indicator with the no-reader reason at once, and no Unavailable_Banner", () => {
    const model = bannerModel(list, new Map([[A, status({ noReader: true })]]), NOW);
    expect(model).toEqual({
      staleIndicators: [
        {
          connectionId: A,
          connectionName: "Lab",
          dataHalls: ["conn-a:r1", "conn-a:r2"],
          lastRefresh: { kind: "at", time: NOW - 1_000 },
          reason: "no-reader",
        },
      ],
      refreshNotices: [],
      unavailableBanners: [],
    });
  });

  it("shows the reason in place of the notice before the first refresh", () => {
    const model = bannerModel(
      list,
      new Map([[A, status({ noReader: true, lastSuccessfulRefresh: null })]]),
      NOW,
    );
    expect(model.staleIndicators).toEqual([
      expect.objectContaining({
        lastRefresh: { kind: "awaiting-first-refresh" },
        reason: "no-reader",
      }),
    ]);
    expect(model.refreshNotices).toEqual([]);
    expect(model.unavailableBanners).toEqual([]);
  });

  it("gives no reason to a Stale_Indicator without noReader", () => {
    const model = bannerModel(
      list,
      new Map([[A, status({ lastSuccessfulRefresh: NOW - 90_001 })]]),
      NOW,
    );
    expect(model.staleIndicators[0]).not.toHaveProperty("reason");
  });
});

describe("bannerModel", () => {
  it("shows nothing for a fresh, available Cloud_Connection", () => {
    expect(bannerModel(list, new Map([[A, status()]]), NOW)).toEqual({
      staleIndicators: [],
      refreshNotices: [],
      unavailableBanners: [],
    });
  });

  it("gives a stale Cloud_Connection a Stale_Indicator with its last refresh, on all its Data_Halls", () => {
    const last = NOW - 90_001;
    const model = bannerModel(list, new Map([[A, status({ lastSuccessfulRefresh: last })]]), NOW);
    expect(model.staleIndicators).toEqual([
      {
        connectionId: A,
        connectionName: "Lab",
        dataHalls: ["conn-a:r1", "conn-a:r2"],
        lastRefresh: { kind: "at", time: last },
      },
    ]);
    expect(model.refreshNotices).toEqual([]);
  });

  it("removes the Stale_Indicator when time or a newer status brings the age within the threshold", () => {
    const stale = status({ lastSuccessfulRefresh: NOW - 90_000 });
    expect(bannerModel(list, new Map([[A, stale]]), NOW).staleIndicators).toEqual([]);
    expect(bannerModel(list, new Map([[A, stale]]), NOW + 1).staleIndicators).toHaveLength(1);
    const newer = status({ lastSuccessfulRefresh: NOW });
    expect(bannerModel(list, new Map([[A, newer]]), NOW + 1).staleIndicators).toEqual([]);
  });

  it("gives a notice, not a Stale_Indicator, before the first refresh and while reads fail", () => {
    const model = bannerModel(
      list,
      new Map([
        [A, status({ lastSuccessfulRefresh: null })],
        [B, status({ readRequestsFailing: true })],
      ]),
      NOW,
    );
    expect(model.staleIndicators).toEqual([]);
    expect(model.refreshNotices).toEqual([
      {
        connectionId: B,
        connectionName: "Azure prod",
        dataHalls: ["conn-b:westeurope"],
        lastRefresh: { kind: "at", time: NOW - 1_000 },
        readRequestsFailing: true,
      },
      {
        connectionId: A,
        connectionName: "Lab",
        dataHalls: ["conn-a:r1", "conn-a:r2"],
        lastRefresh: { kind: "awaiting-first-refresh" },
        readRequestsFailing: false,
      },
    ]);
    expect(lastRefreshText({ kind: "awaiting-first-refresh" }, String)).toBe(
      AWAITING_FIRST_REFRESH,
    );
    expect(lastRefreshText({ kind: "at", time: 42 }, (t) => `t=${t}`)).toBe("t=42");
  });

  it("shows the Unavailable_Banner naming the Cloud_Connection and removes it when the mark clears", () => {
    const marked = bannerModel(list, new Map([[B, status({ unavailable: true })]]), NOW);
    expect(marked.unavailableBanners).toEqual([
      {
        connectionId: B,
        connectionName: "Azure prod",
        dataHalls: ["conn-b:westeurope"],
        text: "The cloud connection Azure prod is unavailable.",
      },
    ]);
    const cleared = bannerModel(list, new Map([[B, status({ unavailable: false })]]), NOW);
    expect(cleared.unavailableBanners).toEqual([]);
  });

  it("names a Cloud_Connection that the Data_Hall list does not hold by its identifier", () => {
    const model = bannerModel(list, new Map([[C, status({ unavailable: true })]]), NOW);
    expect(model.unavailableBanners[0]).toMatchObject({
      connectionId: C,
      connectionName: "conn-c",
      dataHalls: [],
    });
  });
});

describe("bannersOf and statusesOf", () => {
  it("picks the indicators and banners of one Cloud_Connection", () => {
    const model = bannerModel(
      list,
      new Map([
        [A, status({ lastSuccessfulRefresh: 0, unavailable: true })],
        [B, status({ readRequestsFailing: true })],
      ]),
      NOW,
    );
    const a = bannersOf(model, A);
    expect(a.staleIndicator?.connectionId).toBe(A);
    expect(a.unavailableBanner?.connectionId).toBe(A);
    expect(a.refreshNotice).toBeUndefined();
    const b = bannersOf(model, B);
    expect(b.refreshNotice?.connectionId).toBe(B);
    expect(b.staleIndicator).toBeUndefined();
    expect(bannersOf(model, C)).toEqual({});
  });

  it("takes the open Data_Hall's status by its Cloud_Connection", () => {
    expect(statusesOf(undefined).size).toBe(0);
    const s = status({ readRequestsFailing: true });
    const state = fromLayoutAndState({
      racksPerRow: 20,
      dataHall: { id: "conn-a:r1" as DataHallId, connectionId: A, regionName: "r1", rows: [] },
      entities: [],
      components: [],
      links: [],
      associations: [],
      health: { dataHall: { state: "Healthy" }, rows: {}, racks: {}, equipment: {}, items: {} },
      capabilitySet: [],
      operations: [],
      connectionStatus: s,
    });
    expect([...statusesOf(state)]).toEqual([[A, s]]);
  });
});
