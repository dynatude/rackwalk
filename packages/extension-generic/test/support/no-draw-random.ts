// A random source that throws on any draw, for tests of code that must draw nothing (generic-resources
// design choice 13). `fork` gives another such source, so a draw from a fork throws as well.
import type { RandomSource } from "@rackwalk/contract";

/** The error that every draw from `noDrawRandom` throws. */
export class RandomDrawError extends Error {
  constructor(method: string, label: string) {
    super(`unexpected random draw: ${method} on ${label}`);
    this.name = "RandomDrawError";
  }
}

function source(label: string): RandomSource {
  return {
    integer() {
      throw new RandomDrawError("integer", label);
    },
    fraction() {
      throw new RandomDrawError("fraction", label);
    },
    fork(forkLabel: string) {
      return source(`${label}/${forkLabel}`);
    },
  };
}

/** A random source whose every draw, also from a fork, throws a `RandomDrawError`. */
export const noDrawRandom: RandomSource = source("root");
