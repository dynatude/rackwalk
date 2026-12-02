// Unit tests of the sound with a mock AudioContext (hall-polish task 32.8; Requirement 22). The
// DOM tests of the sound controls are task 32.9.
import { describe, expect, it } from "vitest";
import {
  AMBIENT_GAIN,
  CHIME_GAIN,
  CHIME_MIN_INTERVAL_MS,
  fillAmbienceNoise,
  levelDifferenceDb,
  SILENCE_RAMP_S,
  type SoundContext,
  SoundController,
  type SoundParam,
  SUSPEND_AFTER_MS,
} from "./sound.js";

class MockParam implements SoundParam {
  value = 0;
  readonly calls: [string, ...number[]][] = [];
  setValueAtTime(value: number, time: number) {
    this.calls.push(["set", value, time]);
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.calls.push(["linear", value, time]);
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    this.calls.push(["exponential", value, time]);
  }
  setTargetAtTime(target: number, time: number, constant: number) {
    this.calls.push(["target", target, time, constant]);
  }
  cancelScheduledValues(time: number) {
    this.calls.push(["cancel", time]);
  }
  /** The value of the last target or set call. */
  get target(): number | undefined {
    const last = this.calls.filter(([kind]) => kind === "target" || kind === "set").at(-1);
    return last?.[1];
  }
}

class MockNode {
  readonly outputs: MockNode[] = [];
  connect(destination: MockNode) {
    this.outputs.push(destination);
  }
  disconnect() {
    this.outputs.length = 0;
  }
}

class MockSource extends MockNode {
  type = "sine" as OscillatorType;
  buffer: { getChannelData(channel: number): Float32Array } | null = null;
  loop = false;
  readonly frequency = new MockParam();
  started: number | undefined;
  stopped: number | undefined;
  readonly kind: "oscillator" | "buffer";
  constructor(kind: "oscillator" | "buffer") {
    super();
    this.kind = kind;
  }
  start(when = 0) {
    this.started = when;
  }
  stop(when = 0) {
    this.stopped = when;
  }
}

/** Every MockContext made, newest last. */
const contexts: MockContext[] = [];

class MockContext implements SoundContext {
  /** Whether the browser allows sound: then `resume` runs the context. */
  static allowed = false;
  state = "suspended";
  currentTime = 1;
  sampleRate = 100;
  readonly destination = new MockNode();
  readonly gains: (MockNode & { gain: MockParam })[] = [];
  readonly sources: MockSource[] = [];
  resumes = 0;
  suspends = 0;
  constructor() {
    if (MockContext.allowed) this.state = "running";
    contexts.push(this);
  }
  createGain() {
    const node = Object.assign(new MockNode(), { gain: new MockParam() });
    this.gains.push(node);
    return node;
  }
  createOscillator() {
    const node = new MockSource("oscillator");
    this.sources.push(node);
    return node;
  }
  createBufferSource() {
    const node = new MockSource("buffer");
    this.sources.push(node);
    return node;
  }
  createBiquadFilter() {
    return Object.assign(new MockNode(), {
      type: "lowpass" as BiquadFilterType,
      frequency: new MockParam(),
    });
  }
  createBuffer(_channels: number, length: number) {
    const data = new Float32Array(length);
    return { getChannelData: () => data };
  }
  resume() {
    this.resumes += 1;
    if (MockContext.allowed) this.state = "running";
    return Promise.resolve();
  }
  suspend() {
    this.suspends += 1;
    this.state = "suspended";
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
  get master() {
    const master = this.gains[0];
    if (master === undefined) throw new Error("no master gain");
    return master;
  }
  /** The sources playing now: started and not stopped. */
  playing(kind: "oscillator" | "buffer") {
    return this.sources.filter((s) => s.kind === kind && s.stopped === undefined);
  }
}

function setup(options: { on?: boolean; allowed?: boolean } = {}) {
  contexts.length = 0;
  MockContext.allowed = options.allowed ?? true;
  let on = options.on ?? false;
  let time = 0;
  const visibility = {
    hidden: false,
    listeners: [] as (() => void)[],
    addEventListener(_type: "visibilitychange", listener: () => void) {
      this.listeners.push(listener);
    },
    removeEventListener() {},
    set(hidden: boolean) {
      this.hidden = hidden;
      for (const listener of this.listeners) listener();
    },
  };
  const gestureListeners = new Set<() => void>();
  const gestures = {
    addEventListener: (_type: "pointerdown" | "keydown", listener: () => void) =>
      gestureListeners.add(listener),
    removeEventListener: (_type: "pointerdown" | "keydown", listener: () => void) =>
      gestureListeners.delete(listener),
  };
  const timers: { at: number; callback: () => void }[] = [];
  const sound = new SoundController({
    AudioContext: MockContext,
    enabled: () => on,
    visibility,
    gestures,
    now: () => time,
    timers: {
      setTimeout: (callback, ms) => {
        const timer = { at: time + ms, callback };
        timers.push(timer);
        return timer;
      },
      clearTimeout: (handle) => {
        const index = timers.indexOf(handle as (typeof timers)[number]);
        if (index >= 0) timers.splice(index, 1);
      },
    },
  });
  return {
    sound,
    visibility,
    gesture: () => {
      for (const listener of [...gestureListeners]) listener();
    },
    gestureListeners,
    turn(next: boolean) {
      on = next;
      sound.update();
    },
    advance(ms: number) {
      time += ms;
      for (const timer of timers.filter((t) => t.at <= time)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.callback();
      }
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("SoundController (hall-polish Req 22)", () => {
  it("keeps the ambience at least 12 dB below the chime and generates a seamless loop", () => {
    expect(levelDifferenceDb()).toBeGreaterThanOrEqual(12);
    expect(20 * Math.log10(CHIME_GAIN / AMBIENT_GAIN)).toBeCloseTo(levelDifferenceDb());
    const data = new Float32Array(400);
    fillAmbienceNoise(data);
    expect(Math.max(...data.map(Math.abs))).toBeCloseTo(1);
    expect(data[0]).toBeCloseTo(0);
    expect(data[399]).toBeCloseTo(0);
  });

  it("plays nothing while the setting is off, which is the default", () => {
    const t = setup();
    t.sound.setHallOpen(true);
    t.sound.criticalAdded();
    expect(contexts).toHaveLength(0);
    expect(t.sound.pending.value).toBe(false);
  });

  it("loops the ambience while on with a hall open, and chimes at most once in 10 s", () => {
    const t = setup({ on: true });
    const context = contexts[0];
    expect(context?.state).toBe("running");
    expect(context?.playing("buffer")).toHaveLength(0);
    t.sound.setHallOpen(true);
    const [noise] = context?.playing("buffer") ?? [];
    expect(noise?.loop).toBe(true);
    expect(context?.gains.some((g) => g.gain.value === AMBIENT_GAIN)).toBe(true);
    expect(context?.master.gain.target).toBe(1);

    const oscillators = () => context?.sources.filter((s) => s.kind === "oscillator").length ?? 0;
    const before = oscillators();
    t.sound.criticalAdded();
    const chimed = oscillators();
    expect(chimed).toBeGreaterThan(before);
    const peak = context?.gains.flatMap((g) => g.gain.calls).find(([kind]) => kind === "linear");
    expect(peak?.[1]).toBe(CHIME_GAIN);
    t.advance(CHIME_MIN_INTERVAL_MS - 1);
    t.sound.criticalAdded();
    expect(oscillators()).toBe(chimed);
    t.advance(1);
    t.sound.criticalAdded();
    expect(oscillators()).toBeGreaterThan(chimed);

    t.sound.setHallOpen(false);
    expect(context?.playing("buffer")).toHaveLength(0);
  });

  it("silences within 0.5 s of the page hiding and resumes when it is visible again", () => {
    const t = setup({ on: true });
    t.sound.setHallOpen(true);
    const context = contexts[0];
    t.visibility.set(true);
    expect(context?.master.gain.target).toBe(0);
    const [noise] = context?.sources.filter((s) => s.kind === "buffer") ?? [];
    expect(noise?.stopped).toBeLessThanOrEqual((context?.currentTime ?? 0) + SILENCE_RAMP_S);
    expect(SILENCE_RAMP_S).toBeLessThan(0.5);
    t.advance(SUSPEND_AFTER_MS);
    expect(SUSPEND_AFTER_MS).toBeLessThan(500);
    expect(context?.state).toBe("suspended");
    const sources = context?.sources.length ?? 0;
    t.sound.criticalAdded();
    expect(context?.sources.length).toBe(sources);

    t.visibility.set(false);
    expect(context?.state).toBe("running");
    expect(context?.master.gain.target).toBe(1);
    expect(context?.playing("buffer")).toHaveLength(1);
  });

  it("states the pending sound until the next click or key press starts it", async () => {
    const t = setup({ on: true, allowed: false });
    t.sound.setHallOpen(true);
    const context = contexts[0];
    await flush();
    expect(context?.state).toBe("suspended");
    expect(t.sound.pending.value).toBe(true);
    expect(context?.playing("buffer")).toHaveLength(0);
    expect(t.gestureListeners.size).toBeGreaterThan(0);

    MockContext.allowed = true;
    t.gesture();
    await flush();
    expect(t.sound.pending.value).toBe(false);
    expect(t.gestureListeners.size).toBe(0);
    expect(context?.playing("buffer")).toHaveLength(1);

    t.turn(false);
    expect(context?.master.gain.target).toBe(0);
    expect(context?.playing("buffer")).toHaveLength(0);
    expect(t.sound.pending.value).toBe(false);
  });
});
