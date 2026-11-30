// A deterministic `RandomSource` for the tests of the Network_Extension's simulation generator.
//
// The backend's source is built on `pure-rand`, which this package does not depend on, so the stub
// is a small seeded generator of its own: a 32-bit state stepped by mulberry32. A fork's seed is a
// hash of its parent's seed and the fork's label, so a fork depends only on that seed and label and
// not on the numbers drawn from the parent, as the contract asks of `RandomSource.fork`.
import type { RandomSource } from "@rackwalk/contract";

const TWO_TO_32 = 2 ** 32;

/** The FNV-1a hash of a label, mixed with a seed, as an unsigned 32-bit number. */
function forkSeed(seed: number, label: string): number {
  let hash = (0x811c9dc5 ^ seed) >>> 0;
  for (let index = 0; index < label.length; index += 1) {
    hash ^= label.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function source(seed: number): RandomSource {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / TWO_TO_32;
  };
  return {
    integer(min: number, max: number): number {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
        throw new RangeError(`stub integer needs whole min <= max, got ${min} and ${max}`);
      }
      return min + Math.floor(next() * (max - min + 1));
    },
    fraction: next,
    fork(label: string): RandomSource {
      return source(forkSeed(seed, label));
    },
  };
}

/** A deterministic random source: the same seed always gives the same numbers, also from forks. */
export function stubRandom(seed: number): RandomSource {
  return source(seed);
}
