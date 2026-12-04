// @vitest-environment happy-dom
// Property test of the No_Reader display (keyless-connections tasks.md, task 17.3; design.md,
// Property 8 and design choice 8; bugfix.md 2.12 and 3.9).
//
// Feature: keyless-connections, Property 8: No_Reader display
//
// **Validates: Requirements 2.12, 3.9**
//
// For any Cloud_Connection_Status and estimated server time, the banner model shows the
// Stale_Indicator with the `no-reader` reason, and the Banners show its text and the "Connect"
// control, exactly when the status carries `noReader`; `noReader` never brings the
// Unavailable_Banner; and every status without `noReader` gives the model of the preservation
// golden data recorded on the unfixed client (task 2), whatever `noReader` statuses sit beside it.
import type {
  CloudConnectionStatus,
  ConnectionId,
  DataHallId,
  DataHallSummary,
} from "@rackwalk/contract";
import fc from "fast-check";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanUpOverlays,
  labHallUpdate,
  mount,
  overlayStore,
  query,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveUpdate } from "../../test/support/store-feed.js";
import { Banners } from "../overlays/Banners.js";
import { fromDataHallListResponse } from "../state/data-hall-list.js";
import {
  type BannerModel,
  bannerModel,
  bannersOf,
  lastRefreshOf,
  NO_READER_CONNECT_LABEL,
  NO_READER_TEXT,
  unavailableText,
} from "./banners.js";

afterEach(cleanUpOverlays);

const RUNS = 100;
const NOW = Date.UTC(2026, 11, 3, 9, 0, 0);
const CONNECTIONS = ["aws-prod", "azure-dev", "lab", "c11dfe5b-6ef4-4d46-bc2f-8b0324f20efa"];
// Built as text: happy-dom replaces the global `URL`, whose resolution Node does not accept.
const GOLDEN_HREF = import.meta.url.replace(
  /src\/status\/[^/]*$/,
  "test/support/preservation/banners.json",
);

/**
 * Reads the golden data with the Node file functions, loaded without Node types (as the
 * baselines).
 */
async function readGolden(): Promise<GoldenFile> {
  const fsSpecifier = "node:fs/promises";
  const urlSpecifier = "node:url";
  const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
    readFile(path: string, encoding: "utf8"): Promise<string>;
  };
  const url = (await import(/* @vite-ignore */ urlSpecifier)) as {
    fileURLToPath(href: string): string;
  };
  return JSON.parse(await fs.readFile(url.fileURLToPath(GOLDEN_HREF), "utf8")) as GoldenFile;
}

/** The input shape of the preservation golden data (banners.preservation.property.test.ts). */
interface BannerCase {
  readonly halls: readonly {
    readonly connection: number;
    readonly name: string;
    readonly region: string;
  }[];
  readonly statuses: readonly {
    readonly connection: number;
    readonly status: CloudConnectionStatus;
  }[];
  readonly serverOffset: number;
}

interface GoldenFile {
  readonly cases: readonly { readonly input: BannerCase; readonly output: unknown }[];
}

function connectionOf(index: number): ConnectionId {
  return (CONNECTIONS[index] ?? "missing") as ConnectionId;
}

function modelOf(input: BannerCase): BannerModel {
  const dataHalls: DataHallSummary[] = input.halls.map((hall) => ({
    id: `${connectionOf(hall.connection)}:${hall.region}` as DataHallId,
    regionName: hall.region,
    connectionId: connectionOf(hall.connection),
    connectionName: hall.name,
    health: "Healthy",
  }));
  const list = fromDataHallListResponse({ dataHalls, extensions: [] });
  const statuses = new Map(
    input.statuses.map((entry) => [connectionOf(entry.connection), entry.status] as const),
  );
  return bannerModel(list, statuses, NOW + input.serverOffset);
}

/** The model as plain JSON, as the golden data holds it. */
function plain(model: BannerModel): unknown {
  return JSON.parse(JSON.stringify(model));
}

/** The model without the entries of the given Cloud_Connections. */
function without(model: BannerModel, ids: ReadonlySet<ConnectionId>): BannerModel {
  return {
    staleIndicators: model.staleIndicators.filter((item) => !ids.has(item.connectionId)),
    refreshNotices: model.refreshNotices.filter((item) => !ids.has(item.connectionId)),
    unavailableBanners: model.unavailableBanners.filter((item) => !ids.has(item.connectionId)),
  };
}

/** Any status, relative to `base`, with `noReader` absent or set (its type allows only `true`). */
function statusArb(base: number): fc.Arbitrary<CloudConnectionStatus> {
  return fc
    .record({
      lastSuccessfulRefresh: fc.option(fc.integer({ min: -400_000, max: 5_000 }), { nil: null }),
      refreshInterval: fc.constantFrom(5_000, 30_000, 60_000, 300_000),
      readRequestsFailing: fc.boolean(),
      unavailable: fc.boolean(),
      noReader: fc.boolean(),
    })
    .map(({ lastSuccessfulRefresh, noReader, ...rest }) => ({
      lastSuccessfulRefresh: lastSuccessfulRefresh === null ? null : base + lastSuccessfulRefresh,
      ...rest,
      ...(rest.unavailable ? { unavailableError: "The credentials could not be read" } : {}),
      ...(noReader ? { noReader: true as const } : {}),
    }));
}

const connectionIndexArb = fc.integer({ min: 0, max: CONNECTIONS.length - 1 });

const caseArb: fc.Arbitrary<BannerCase> = fc.record({
  halls: fc.array(
    fc.record({
      connection: connectionIndexArb,
      name: fc.constantFrom("Lab", "Azure prod", "AWS prod", "lab"),
      region: fc.constantFrom("eu-west-1", "us-east-1", "westeurope", "r1"),
    }),
    { maxLength: 6 },
  ),
  statuses: fc.uniqueArray(fc.record({ connection: connectionIndexArb, status: statusArb(NOW) }), {
    maxLength: 4,
    selector: (entry) => entry.connection,
  }),
  serverOffset: fc.integer({ min: -10_000, max: 1_000_000 }),
});

describe("Feature: keyless-connections, Property 8: No_Reader display", () => {
  it("shows the no-reader Stale_Indicator exactly for noReader, never its Unavailable_Banner", () => {
    fc.assert(
      fc.property(caseArb, (input) => {
        const model = modelOf(input);
        const noReaders = new Set<ConnectionId>();
        for (const { connection, status } of input.statuses) {
          const id = connectionOf(connection);
          const banners = bannersOf(model, id);
          if (status.noReader === true) {
            noReaders.add(id);
            expect(banners.staleIndicator?.reason).toBe("no-reader");
            expect(banners.staleIndicator?.lastRefresh).toEqual(lastRefreshOf(status));
            expect(banners.refreshNotice).toBeUndefined();
          } else {
            expect(banners.staleIndicator?.reason).toBeUndefined();
          }
          // The Unavailable_Banner follows `unavailable` alone, never `noReader`.
          expect(banners.unavailableBanner !== undefined).toBe(status.unavailable);
        }
        // The statuses without `noReader` give the model they give on their own.
        const rest: BannerCase = {
          ...input,
          statuses: input.statuses.filter((entry) => entry.status.noReader !== true),
        };
        expect(plain(without(model, noReaders))).toEqual(plain(modelOf(rest)));
      }),
      { numRuns: RUNS },
    );
  });

  it("gives the golden model for every status without noReader, beside any noReader status", async () => {
    const golden = await readGolden();
    expect(golden.cases.length).toBeGreaterThanOrEqual(RUNS);
    fc.assert(
      fc.property(
        fc.constantFrom(...golden.cases),
        fc.option(fc.record({ connection: connectionIndexArb, status: statusArb(NOW) })),
        ({ input, output }, extra) => {
          // The recorded statuses, none of which carries `noReader`.
          const statuses = input.statuses;
          expect(plain(modelOf(input)), JSON.stringify(input)).toEqual(output);
          // A Cloud_Connection in No_Reader beside them leaves their model as recorded.
          const taken = new Set(input.statuses.map((entry) => entry.connection));
          if (extra === null || taken.has(extra.connection)) return;
          const withExtra = modelOf({
            ...input,
            statuses: [
              ...statuses,
              { connection: extra.connection, status: { ...extra.status, noReader: true } },
            ],
          });
          const extraId = connectionOf(extra.connection);
          expect(plain(without(withExtra, new Set([extraId])))).toEqual(output);
          expect(bannersOf(withExtra, extraId).staleIndicator?.reason).toBe("no-reader");
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("renders the reason and the Connect control exactly for noReader", () => {
    fc.assert(
      fc.property(statusArb(0), fc.integer({ min: 0, max: 1_000_000 }), (status, offset) => {
        cleanUpOverlays();
        const { store, setNow, tick } = overlayStore();
        update(() => store.setConnected(true));
        const connects: string[] = [];
        const root = mount(
          h(Banners, {
            store,
            formatTime: (epochMs: number) => `T${epochMs}`,
            onConnect: (id: string) => connects.push(id),
          }),
        );
        const shifted: CloudConnectionStatus = {
          ...status,
          lastSuccessfulRefresh:
            status.lastSuccessfulRefresh === null ? null : status.lastSuccessfulRefresh + offset,
        };
        setNow(offset);
        update(() =>
          receiveUpdate(store, labHallUpdate([{ change: "connection-status", status: shifted }])),
        );
        update(tick);
        const noReader = status.noReader === true;
        const statusText = textOf(query(root, '[role="status"]'));
        const alertText = textOf(query(root, '[role="alert"]'));
        expect(statusText.includes(NO_READER_TEXT)).toBe(noReader);
        const buttons = [...root.querySelectorAll("button")].filter(
          (button) => button.textContent === NO_READER_CONNECT_LABEL,
        );
        expect(buttons.length).toBe(noReader ? 1 : 0);
        expect(alertText.includes(unavailableText("Lab"))).toBe(status.unavailable);
        if (noReader) {
          update(() => buttons[0]?.click());
          expect(connects).toEqual(["c1"]);
        }
      }),
      { numRuns: RUNS },
    );
  });
});
