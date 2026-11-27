// Feature: hall-view, Property 20: View_Layer on/off state round-trips across receiving the
// Data_Hall list.
// For all sequences of turning View_Layers on and off, the on or off state of each View_Layer,
// keyed by its Extension name, after the Rackwalk_Client applies the stored Rackwalk_Settings on
// receiving the Data_Hall list again, including in a new Session, equals that View_Layer's state
// before, and a View_Layer with no stored state is on.
//
// **Validates: Requirements 8.6, 10.14, 10.15, 10.22**
//
// The test runs a generated sequence of commands against one in-memory storage: turning the
// View_Layer of a name on or off with `setViewLayer`, turning the Reduced_Detail_Mode on or off
// with `setReducedDetailMode`, starting a new Session (a new `LocalStorageSettings` over the same
// storage, task 10.2), and receiving the Data_Hall list (`applyStoredViewLayers`). The model is
// the set of View_Layers that the client shows: every View_Layer starts on, because nothing is
// stored, and each turn of a declared View_Layer changes it. At each receipt the applied set must
// equal the model, and the stored Reduced_Detail_Mode must equal the User's last choice
// (Requirement 8, criterion 6).
//
// Names are drawn from every declared Extension, including the Compute_Extension and generated
// Extensions without a View_Layer, which must never be in the applied set, and from decoys that
// no declaration names, among them View_Layer display names and `__proto__`, whose stored states
// must turn no declared View_Layer on or off.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import {
  applyStoredViewLayers,
  LocalStorageSettings,
  type SettingsStorage,
  setReducedDetailMode,
  setViewLayer,
} from "./settings.js";

const NUM_RUNS = 200;

/** An in-memory stand-in for the DOM `Storage`, shared by every Session of one run. */
class MemoryStorage implements SettingsStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

type Command =
  | { readonly kind: "setViewLayer"; readonly pick: number; readonly on: boolean }
  | { readonly kind: "setReducedDetailMode"; readonly on: boolean }
  | { readonly kind: "newSession" }
  | { readonly kind: "receiveHallList" };

const commandArb: fc.Arbitrary<Command> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("setViewLayer" as const),
      pick: fc.nat({ max: 1_000 }),
      on: fc.boolean(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("setReducedDetailMode" as const),
      on: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.constant<Command>({ kind: "newSession" }) },
  { weight: 2, arbitrary: fc.constant<Command>({ kind: "receiveHallList" }) },
);

/** Names that no generated declaration uses; their stored states must change no View_Layer. */
const DECOY_NAMES = ["Ext9", "Layer 1", "Layer 2", "__proto__", "constructor", ""];

describe("Property 20: View_Layer on/off state round-trips across receiving the Data_Hall list", () => {
  it("applies on each receipt, in this and in new Sessions, the state each View_Layer had before", () => {
    fc.assert(
      fc.property(
        arbPublicDeclarations(),
        fc.array(commandArb, { maxLength: 30 }),
        (set, commands) => {
          const decls = set.declarations;
          const withLayer = new Set(
            decls.filter((decl) => decl.viewLayer !== undefined).map((decl) => decl.name),
          );
          const pool = [...decls.map((decl) => decl.name), ...DECOY_NAMES];

          const storage = new MemoryStorage();
          let settings = new LocalStorageSettings(storage);

          // Nothing is stored yet, so the first receipt turns every View_Layer on.
          let shown = new Set(applyStoredViewLayers(decls, settings));
          expect(shown).toEqual(withLayer);
          let reducedDetail = false;

          const receive = (): void => {
            const applied = new Set(applyStoredViewLayers(decls, settings));
            expect(applied).toEqual(shown);
            expect(settings.get().reducedDetailMode).toBe(reducedDetail);
            shown = applied;
          };

          for (const command of commands) {
            switch (command.kind) {
              case "setViewLayer": {
                const name = pool[command.pick % pool.length] ?? DECOY_NAMES[0];
                if (name === undefined) break;
                setViewLayer(settings, name, command.on);
                if (withLayer.has(name)) {
                  if (command.on) shown.add(name);
                  else shown.delete(name);
                }
                break;
              }
              case "setReducedDetailMode":
                setReducedDetailMode(settings, command.on);
                reducedDetail = command.on;
                break;
              case "newSession":
                settings = new LocalStorageSettings(storage);
                break;
              case "receiveHallList":
                receive();
                break;
            }
          }

          // The sequence ends with a receipt in the same Session and one in a new Session.
          receive();
          settings = new LocalStorageSettings(storage);
          receive();
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
