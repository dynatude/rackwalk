// The seeded random source of the Simulated_Adapter (design.md, "Simulated_Adapter"; Req 1.6).
// Pure: no I/O, no `Math.random`, no clock.
//
// The contract's `RandomSource` over `pure-rand`'s xoroshiro128+ generator, which is jumpable.
// Every source has a starting state that draws never change. Its own draws advance a copy of that
// state, and `fork(label)` gives an independent sub-stream for one purpose, such as one Region, one
// Availability_Zone, or one generated kind:
// - the fork's starting state is the parent's starting state advanced by `jump` (2^64 steps of the
//   generator), mixed with a hash of the label;
// - so a fork depends only on the parent's starting state and the label, never on how many numbers
//   the parent or a sibling has drawn, and adding draws for one purpose does not shift the numbers
//   of another;
// - forks with different labels start from unrelated states, and the 128-bit states make a
//   collision between two sub-streams of one simulation negligible.
// The root source spreads the 32-bit seed over the 128-bit state with the same mixing, because
// `pure-rand`'s own seeding leaves the first outputs of close seeds alike.
import type { RandomSource } from "@rackwalk/contract";
import { uniformFloat64 } from "pure-rand/distribution/uniformFloat64";
import { uniformInt } from "pure-rand/distribution/uniformInt";
import { xoroshiro128plusFromState } from "pure-rand/generator/xoroshiro128plus";
import type { JumpableRandomGenerator } from "pure-rand/types/JumpableRandomGenerator";

/** The four 32-bit words of a xoroshiro128+ state. */
type State = readonly [number, number, number, number];

/** Per-word offsets, so the four words of a mixed state differ for one input. */
const LANE_OFFSETS = [0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f] as const;

/** The finalizer of MurmurHash3: spreads every input bit over the 32-bit result. */
function fmix32(value: number): number {
  let h = value | 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h | 0;
}

/** A 128-bit state from the given words and the UTF-16 code units of `label`. */
function mixState(words: readonly number[], label: string): State {
  const lanes = [...LANE_OFFSETS] as number[];
  const absorb = (value: number): void => {
    for (let lane = 0; lane < 4; lane += 1) {
      const current = lanes[lane] ?? 0;
      lanes[lane] = fmix32(Math.imul(current ^ value, 0x01000193) + (LANE_OFFSETS[lane] ?? 0));
    }
  };
  for (const word of words) {
    absorb(word);
  }
  absorb(label.length);
  for (let index = 0; index < label.length; index += 1) {
    absorb(label.charCodeAt(index));
  }
  // Cross the lanes, so each word of the result depends on every absorbed value through all lanes.
  const [a = 0, b = 0, c = 0, d = 0] = lanes;
  const state: [number, number, number, number] = [
    fmix32(a ^ Math.imul(b, 3)),
    fmix32(b ^ Math.imul(c, 5)),
    fmix32(c ^ Math.imul(d, 7)),
    fmix32(d ^ Math.imul(a, 11)),
  ];
  // xoroshiro128+ never leaves the all-zero state, so that state must not start a stream.
  if (state.every((word) => word === 0)) {
    state[0] = 1;
  }
  return state;
}

class SeededRandomSource implements RandomSource {
  readonly #start: State;
  readonly #generator: JumpableRandomGenerator;

  constructor(start: State) {
    this.#start = start;
    this.#generator = xoroshiro128plusFromState(start);
  }

  integer(min: number, max: number): number {
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) {
      throw new RangeError(`integer(${min}, ${max}) needs two safe integers with min <= max`);
    }
    return uniformInt(this.#generator, min, max);
  }

  fraction(): number {
    return uniformFloat64(this.#generator);
  }

  fork(label: string): RandomSource {
    const jumped = xoroshiro128plusFromState(this.#start);
    jumped.jump();
    return new SeededRandomSource(mixState(jumped.getState(), label));
  }
}

/**
 * The root random source of one simulated Cloud_Connection (Req 1.6): the same seed gives the same
 * numbers and the same forks.
 *
 * @param seed The Simulated_Adapter seed, an unsigned 32-bit integer (`SIMULATION_SEED_RANGE`).
 */
export function createRandomSource(seed: number): RandomSource {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
    throw new RangeError(`The seed ${seed} is not an unsigned 32-bit integer`);
  }
  return new SeededRandomSource(mixState([seed | 0], "rackwalk-simulation"));
}
