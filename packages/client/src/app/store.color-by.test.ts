// Unit tests of the store's Color_By_Mode (hall-polish tasks.md, task 32.3; Requirement 4,
// criteria 4, 5, and 13): the modes offered for the open Data_Hall, the choice stored in the
// Rackwalk_Settings, and the stored mode applied, or None where the Data_Hall does not offer it.
import type {
  ConnectionId,
  DataHallId,
  DataHallListResponse,
  ExtensionDeclarationPublic,
  FeatureId,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import { receiveHall, receiveList, receiveUpdate } from "../../test/support/store-feed.js";
import {
  COMPUTE_CLIENT_PART,
  COMPUTE_EXTENSION_NAME,
  VM_ACTIVITY_FEATURE,
} from "../extensions/compute/appearances.js";
import { colorByModeIdOf } from "../overlays/ColorByControl.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { LocalStorageSettings } from "../settings/settings.js";
import { AppStore } from "./store.js";

const hall = "c1:region-1" as DataHallId;
const connection = "c1" as ConnectionId;

const COMPUTE: ExtensionDeclarationPublic = {
  name: COMPUTE_EXTENSION_NAME,
  entityKinds: [],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [],
  operations: [],
};

function list(extensions: ExtensionDeclarationPublic[]): DataHallListResponse {
  return {
    dataHalls: [
      {
        id: hall,
        regionName: "region-1",
        connectionId: connection,
        connectionName: "Lab",
        health: "Healthy",
      },
    ],
    extensions,
  };
}

let stores: AppStore[] = [];
afterEach(() => {
  for (const store of stores) store.dispose();
  stores = [];
});

function openStore(
  settings: LocalStorageSettings,
  extensions: ExtensionDeclarationPublic[],
  capabilitySet: FeatureId[] = [],
): AppStore {
  const store = new AppStore({
    settings,
    serverNow: () => 0,
    timers: { setInterval: () => 1, clearInterval: () => {} },
    colorByRegistry: buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry,
  });
  stores.push(store);
  receiveList(store, list(extensions));
  store.openDataHall(hall);
  receiveHall(store, { ...fixedHallResponse([]), capabilitySet });
  return store;
}

const ids = (store: AppStore) => store.colorByModes.value.map((mode) => mode.id);

describe("the Color_By_Mode of the open Data_Hall (hall-polish Req 4.4, 4.5, 4.13)", () => {
  it("offers the modes of the enabled Extensions and of the Capability_Set", () => {
    const settings = new LocalStorageSettings(null);
    expect(ids(openStore(settings, []))).toEqual(["none", "availability-zone"]);
    expect(ids(openStore(settings, [COMPUTE]))).toEqual([
      "none",
      "availability-zone",
      "vm-size",
      "host-cpu",
      "host-memory",
    ]);
    expect(ids(openStore(settings, [COMPUTE], [VM_ACTIVITY_FEATURE as FeatureId]))).toContain(
      "vm-cpu-activity",
    );
  });

  it("stores a choice and applies it", () => {
    const settings = new LocalStorageSettings(null);
    const store = openStore(settings, [COMPUTE]);
    expect(store.colorBy.value.kind).toBe("none");
    store.chooseColorBy("host-cpu");
    expect(settings.get().colorByMode).toBe("host-cpu");
    expect(colorByModeIdOf(store.colorBy.value)).toBe("host-cpu");
  });

  it("applies None where the stored mode is not offered, and keeps the stored mode", () => {
    const settings = new LocalStorageSettings(null);
    settings.update({ colorByMode: "vm-cpu-activity" });
    const store = openStore(settings, [COMPUTE]);
    expect(store.colorBy.value.kind).toBe("none");
    expect(settings.get().colorByMode).toBe("vm-cpu-activity");
    // The Capability_Set gains the feature: the stored mode applies.
    receiveUpdate(store, {
      connectionId: connection,
      parts: [
        {
          kind: "hall",
          dataHall: hall,
          changes: [
            { change: "capability-set", capabilitySet: [VM_ACTIVITY_FEATURE as FeatureId] },
          ],
          associations: { added: [], removed: [] },
        },
      ],
    });
    expect(colorByModeIdOf(store.colorBy.value)).toBe("vm-cpu-activity");
  });

  it("reads the stored mode again after a Settings_Panel change", () => {
    const settings = new LocalStorageSettings(null);
    const store = openStore(settings, [COMPUTE]);
    settings.update({ colorByMode: "availability-zone" });
    expect(store.colorBy.value.kind).toBe("none");
    store.settingsChanged();
    expect(store.colorBy.value.kind).toBe("availability-zone");
  });
});
