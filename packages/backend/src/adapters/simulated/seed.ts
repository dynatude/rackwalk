// The seed of a simulated Cloud_Connection (Req 1.6; task 10.1).
//
// The configured seed where the Simulated_Adapter settings give one, else a seed chosen once when
// the Inventory_Service loads the Cloud_Connection. The choice is the loading boundary's one source
// of randomness, through `node:crypto`; the simulation itself only uses the seed it is given, so
// `generateWorld` stays pure and every later draw follows from the seed.
import { randomInt } from "node:crypto";
import { SIMULATION_SEED_RANGE, type SimSettings } from "@rackwalk/contract";

/** A seed drawn uniformly from the allowed Simulated_Adapter seeds. */
export function chooseSimulationSeed(): number {
  return randomInt(SIMULATION_SEED_RANGE.min, SIMULATION_SEED_RANGE.max + 1);
}

/**
 * The seed of a simulated Cloud_Connection: the configured one, else one from `choose`, which the
 * caller invokes once at load and keeps for the Cloud_Connection's life.
 *
 * @param settings The Cloud_Connection's Simulated_Adapter settings.
 * @param choose Chooses a seed where none is configured; `chooseSimulationSeed` by default.
 */
export function resolveSimulationSeed(
  settings: Pick<SimSettings, "seed">,
  choose: () => number = chooseSimulationSeed,
): number {
  return settings.seed ?? choose();
}
