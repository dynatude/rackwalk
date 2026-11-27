// One update sink that hands each emission of the State_Sync to several sinks in turn (design.md,
// "Request and update flows"). The entry point gives the State_Sync one sink, and both the
// HallDataService, which drops the memoized Layout and state of each changed Data_Hall, and the
// update hub, which sends the update to the clients, need every emission. List the
// HallDataService first: a client that requests the Layout and state as soon as an update reaches
// it then never receives a response from before the update.
//
// A sink that throws does not keep the emission from the sinks after it. Once every sink has run,
// the first error is thrown again, so the State_Sync records its `sink-failed` problem.
import type { StateSyncEmission, UpdateSink } from "./state-sync.js";

/** The sink that calls each of the sinks in order with every emission (file header). */
export function fanOut(...sinks: readonly UpdateSink[]): UpdateSink {
  return (emission: StateSyncEmission) => {
    let failed = false;
    let failure: unknown;
    for (const sink of sinks) {
      try {
        sink(emission);
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }
    if (failed) {
      throw failure;
    }
  };
}
