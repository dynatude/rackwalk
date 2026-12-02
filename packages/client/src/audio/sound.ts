// The sound of the Rackwalk_Client (hall-polish tasks.md, task 32.8; Requirement 22; design choice
// 22): the Ambient_Sound and the Critical_Chime, both generated in the browser with the Web Audio
// API, so no audio file is fetched (Requirement 1, criterion 1; Requirement 22, criterion 9).
//
// `SoundController` reads the `sound` setting through `enabled()` and is told of each change with
// `update()`; the Settings_Panel's checkbox, the sound control beside the Position_Readout, and the
// `v` key all change the setting through the Settings_Panel controller, whose `applied` callback
// calls `update()`. The rules:
// - While the setting is off, nothing plays (criterion 1). No AudioContext is created before the
//   setting is first on.
// - While the setting is on, a Data_Hall is open (`setHallOpen`), and the page is visible, the
//   Ambient_Sound loops (criterion 4): a looped buffer of brown noise through a low-pass filter
//   with a low hum, at `AMBIENT_GAIN`, at least 12 dB below the Critical_Chime's `CHIME_GAIN`
//   (`levelDifferenceDb`). Both sources peak at 1 before their gain, so the gains compare levels.
// - `criticalAdded()` is called once for each State_Sync update that adds Critical notifications;
//   it plays the Critical_Chime while the setting is on and the page visible, at most once in
//   `CHIME_MIN_INTERVAL_MS` (criterion 5). A chime left out by the limit is not played later.
// - When the page becomes hidden, the master gain falls to silence within `SILENCE_RAMP_S`, the
//   ambience stops, and the AudioContext is suspended after `SUSPEND_AFTER_MS`, all well within
//   the 0.5 seconds of criterion 6. When the page becomes visible again with the setting on, the
//   ambience resumes (criterion 7).
// - The browser may not yet allow the page to play sound: the AudioContext is then "suspended"
//   before any user gesture. While the setting is on and the browser has not allowed sound,
//   `pending` is true, so the controls state that the sound starts with the next click or key
//   press; the next `pointerdown` or `keydown` on the gesture target resumes the AudioContext, and
//   the sound starts once it runs (criterion 8).
//
// The AudioContext constructor, the visibility source, the gesture target, the clock, and the
// timers are injected, so tests run with a mock AudioContext and no DOM.
import { type ReadonlySignal, signal } from "@preact/signals";
import type { VisibilitySource } from "../settings/settings.js";

// ---- The part of the Web Audio API that the sound uses ------------------------------------------

/** An `AudioParam`. */
export interface SoundParam {
  value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): unknown;
  cancelScheduledValues(cancelTime: number): unknown;
}

/** An `AudioNode`. */
export interface SoundNode {
  connect(destination: SoundNode): unknown;
  disconnect(): void;
}

export interface SoundGainNode extends SoundNode {
  readonly gain: SoundParam;
}

export interface SoundOscillatorNode extends SoundNode {
  type: OscillatorType;
  readonly frequency: SoundParam;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface SoundFilterNode extends SoundNode {
  type: BiquadFilterType;
  readonly frequency: SoundParam;
}

export interface SoundBuffer {
  getChannelData(channel: number): Float32Array;
}

export interface SoundBufferSourceNode extends SoundNode {
  buffer: SoundBuffer | null;
  loop: boolean;
  start(when?: number): void;
  stop(when?: number): void;
}

/** An `AudioContext`; the browser's satisfies it. */
export interface SoundContext {
  readonly state: string;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: SoundNode;
  createGain(): SoundGainNode;
  createOscillator(): SoundOscillatorNode;
  createBiquadFilter(): SoundFilterNode;
  createBufferSource(): SoundBufferSourceNode;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): SoundBuffer;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
}

/** The `AudioContext` constructor, such as `window.AudioContext`. */
export type SoundContextCtor = new () => SoundContext;

/** Where the next click or key press is heard, such as the document. */
export interface GestureTarget {
  addEventListener(type: "pointerdown" | "keydown", listener: () => void, capture: boolean): void;
  removeEventListener(
    type: "pointerdown" | "keydown",
    listener: () => void,
    capture: boolean,
  ): void;
}

export interface SoundTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

// ---- Levels and times ---------------------------------------------------------------------------

/** The gain of the Ambient_Sound, whose sources peak at 1. */
export const AMBIENT_GAIN = 0.04;
/** The peak gain of the Critical_Chime, whose partials sum to a peak of 1. */
export const CHIME_GAIN = 0.35;
/** The shortest time between two Critical_Chimes (criterion 5). */
export const CHIME_MIN_INTERVAL_MS = 10_000;
/** The length of the Critical_Chime in seconds. */
export const CHIME_LENGTH_S = 1.2;
/** The time constant of the fall to silence when the page hides or the sound turns off. */
export const SILENCE_TIME_CONSTANT_S = 0.02;
/** The time by which the master gain has fallen below -80 dB (4.6 time constants), under 0.5 s. */
export const SILENCE_RAMP_S = 0.1;
/** When the AudioContext is suspended after the fall to silence, under the 500 ms of criterion 6. */
export const SUSPEND_AFTER_MS = 250;
/** The length of the looped ambience buffer in seconds. */
export const AMBIENCE_LOOP_S = 4;

/** How far the Ambient_Sound lies below the Critical_Chime, in decibels (criterion 4: ≥ 12). */
export function levelDifferenceDb(): number {
  return 20 * Math.log10(CHIME_GAIN / AMBIENT_GAIN);
}

/** The text beside the sound controls while the browser has not yet allowed sound (criterion 8). */
export const SOUND_PENDING_TEXT = "The sound starts with your next click or key press.";

// ---- The generated sounds -----------------------------------------------------------------------

/**
 * Fills `data` with brown noise whose ends meet at zero, so the loop has no step, scaled to a peak
 * of 1. Deterministic: a fixed linear congruential generator, not `Math.random`.
 */
export function fillAmbienceNoise(data: Float32Array): void {
  let seed = 0x2f6b_4a1d;
  let last = 0;
  for (let i = 0; i < data.length; i += 1) {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    const white = seed / 0x1_0000_0000 - 0.5;
    last = (last + 0.04 * white) / 1.02;
    data[i] = last;
  }
  const n = data.length;
  if (n === 0) return;
  const first = data[0] ?? 0;
  const end = data[n - 1] ?? 0;
  let peak = 0;
  for (let i = 0; i < n; i += 1) {
    const value = (data[i] ?? 0) - (first + ((end - first) * i) / Math.max(1, n - 1));
    data[i] = value;
    peak = Math.max(peak, Math.abs(value));
  }
  if (peak === 0) return;
  for (let i = 0; i < n; i += 1) data[i] = (data[i] ?? 0) / peak;
}

/** The share of the noise and of the hum in the ambience; they sum to 1, so it peaks at 1. */
const NOISE_SHARE = 0.75;
const HUM_SHARE = 0.25;
const HUM_HZ = 110;
const AMBIENCE_LOWPASS_HZ = 700;
/** The partials of the Critical_Chime in hertz and their shares, which sum to 1. */
const CHIME_PARTIALS: readonly (readonly [number, number])[] = [
  [880, 0.6],
  [1_318.5, 0.4],
];

interface Ambience {
  noise: SoundBufferSourceNode;
  hum: SoundOscillatorNode;
}

// ---- The controller -----------------------------------------------------------------------------

export interface SoundDeps {
  /** The AudioContext constructor; null where the browser has none, which plays nothing. */
  AudioContext: SoundContextCtor | null;
  /** Whether the `sound` setting of the Rackwalk_Settings is on. */
  enabled(): boolean;
  /** The page's visibility, such as the document. */
  visibility: VisibilitySource;
  /** Where the next click or key press starts a sound that the browser held back. */
  gestures: GestureTarget;
  /** The client clock in epoch milliseconds, for the chime limit. */
  now(): number;
  timers: SoundTimers;
}

/** The Ambient_Sound and the Critical_Chime; see the file header. */
export class SoundController {
  readonly #deps: SoundDeps;
  readonly #pending = signal(false);
  #context: SoundContext | null = null;
  #master: SoundGainNode | null = null;
  #buffer: SoundBuffer | null = null;
  #ambience: Ambience | null = null;
  /** Whether the AudioContext has run once: the browser allows the page to play sound. */
  #allowed = false;
  #hallOpen = false;
  #lastChime: number | null = null;
  #suspendTimer: unknown = null;
  #listening = false;
  #disposed = false;

  constructor(deps: SoundDeps) {
    this.#deps = deps;
    deps.visibility.addEventListener("visibilitychange", this.#onVisibility);
    this.update();
  }

  /**
   * True while the setting is on and the browser has not yet allowed sound: the controls state
   * that the sound starts with the next click or key press (criterion 8).
   */
  get pending(): ReadonlySignal<boolean> {
    return this.#pending;
  }

  /** The setting may have changed: start or stop the sound to match. */
  update(): void {
    if (this.#disposed) return;
    const on = this.#deps.enabled();
    if (!on) this.#stopListening();
    if (on && this.#context === null && !this.#deps.visibility.hidden) this.#createContext();
    this.#setPending(on && this.#context !== null && !this.#allowed);
    if (on && this.#context !== null && !this.#allowed) this.#tryResume();
    this.#apply();
  }

  /** Whether a Data_Hall is open in the Hall_View, for the Ambient_Sound. */
  setHallOpen(open: boolean): void {
    if (this.#hallOpen === open) return;
    this.#hallOpen = open;
    this.#apply();
  }

  /** A State_Sync update added Critical notifications: one chime, at most once in 10 s. */
  criticalAdded(): void {
    const context = this.#context;
    const master = this.#master;
    if (context === null || master === null || !this.#audible()) return;
    const now = this.#deps.now();
    if (this.#lastChime !== null && now - this.#lastChime < CHIME_MIN_INTERVAL_MS) return;
    this.#lastChime = now;
    const start = context.currentTime;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(CHIME_GAIN, start + 0.01);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + CHIME_LENGTH_S);
    envelope.connect(master);
    for (const [hz, share] of CHIME_PARTIALS) {
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = hz;
      const level = context.createGain();
      level.gain.value = share;
      oscillator.connect(level);
      level.connect(envelope);
      oscillator.start(start);
      oscillator.stop(start + CHIME_LENGTH_S + 0.05);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#deps.visibility.removeEventListener("visibilitychange", this.#onVisibility);
    this.#stopListening();
    this.#clearSuspendTimer();
    this.#stopAmbience(0);
    const context = this.#context;
    this.#context = null;
    if (context !== null) void context.close().catch(ignore);
  }

  // ---- Internals ----

  #audible(): boolean {
    return (
      !this.#disposed &&
      this.#deps.enabled() &&
      !this.#deps.visibility.hidden &&
      this.#allowed &&
      this.#context !== null
    );
  }

  readonly #onVisibility = (): void => {
    if (this.#deps.visibility.hidden) this.#apply();
    else this.update();
  };

  readonly #onGesture = (): void => {
    if (this.#context === null || this.#allowed) {
      this.#stopListening();
      return;
    }
    this.#tryResume();
  };

  #createContext(): void {
    const Ctor = this.#deps.AudioContext;
    if (Ctor === null) return;
    try {
      this.#context = new Ctor();
    } catch {
      this.#context = null;
      return;
    }
    const master = this.#context.createGain();
    master.gain.value = 0;
    master.connect(this.#context.destination);
    this.#master = master;
    this.#checkAllowed();
  }

  /** Asks the AudioContext to run; it does once the browser allows sound. */
  #tryResume(): void {
    const context = this.#context;
    if (context === null) return;
    this.#checkAllowed();
    if (this.#allowed) return;
    this.#listen();
    void context.resume().then(() => this.#checkAllowed(), ignore);
  }

  #checkAllowed(): void {
    const context = this.#context;
    if (this.#allowed || context === null || context.state !== "running") return;
    this.#allowed = true;
    this.#stopListening();
    this.#setPending(false);
    this.#apply();
  }

  #listen(): void {
    if (this.#listening) return;
    this.#listening = true;
    this.#deps.gestures.addEventListener("pointerdown", this.#onGesture, true);
    this.#deps.gestures.addEventListener("keydown", this.#onGesture, true);
  }

  #stopListening(): void {
    if (!this.#listening) return;
    this.#listening = false;
    this.#deps.gestures.removeEventListener("pointerdown", this.#onGesture, true);
    this.#deps.gestures.removeEventListener("keydown", this.#onGesture, true);
  }

  #setPending(pending: boolean): void {
    if (this.#pending.peek() !== pending) this.#pending.value = pending;
  }

  /** Plays or silences to match the setting, the visibility, and the open Data_Hall. */
  #apply(): void {
    const context = this.#context;
    const master = this.#master;
    if (context === null || master === null) return;
    if (!this.#audible()) {
      this.#silence(context, master);
      return;
    }
    this.#clearSuspendTimer();
    if (context.state === "suspended") void context.resume().catch(ignore);
    const now = context.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(1, now, SILENCE_TIME_CONSTANT_S);
    if (this.#hallOpen) this.#startAmbience(context, master);
    else this.#stopAmbience(now);
  }

  #silence(context: SoundContext, master: SoundGainNode): void {
    const now = context.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(0, now, SILENCE_TIME_CONSTANT_S);
    this.#stopAmbience(now + SILENCE_RAMP_S);
    if (this.#suspendTimer !== null || context.state !== "running") return;
    this.#suspendTimer = this.#deps.timers.setTimeout(() => {
      this.#suspendTimer = null;
      if (this.#context === context && !this.#audible()) void context.suspend().catch(ignore);
    }, SUSPEND_AFTER_MS);
  }

  #clearSuspendTimer(): void {
    if (this.#suspendTimer === null) return;
    this.#deps.timers.clearTimeout(this.#suspendTimer);
    this.#suspendTimer = null;
  }

  #startAmbience(context: SoundContext, master: SoundGainNode): void {
    if (this.#ambience !== null) return;
    if (this.#buffer === null) {
      const length = Math.max(1, Math.round(context.sampleRate * AMBIENCE_LOOP_S));
      const buffer = context.createBuffer(1, length, context.sampleRate);
      fillAmbienceNoise(buffer.getChannelData(0));
      this.#buffer = buffer;
    }
    const level = context.createGain();
    level.gain.value = AMBIENT_GAIN;
    level.connect(master);
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = AMBIENCE_LOWPASS_HZ;
    const noiseShare = context.createGain();
    noiseShare.gain.value = NOISE_SHARE;
    const noise = context.createBufferSource();
    noise.buffer = this.#buffer;
    noise.loop = true;
    noise.connect(filter);
    filter.connect(noiseShare);
    noiseShare.connect(level);
    const humShare = context.createGain();
    humShare.gain.value = HUM_SHARE;
    const hum = context.createOscillator();
    hum.type = "sine";
    hum.frequency.value = HUM_HZ;
    hum.connect(humShare);
    humShare.connect(level);
    const start = context.currentTime;
    noise.start(start);
    hum.start(start);
    this.#ambience = { noise, hum };
  }

  #stopAmbience(at: number): void {
    const ambience = this.#ambience;
    if (ambience === null) return;
    this.#ambience = null;
    try {
      ambience.noise.stop(at);
      ambience.hum.stop(at);
    } catch {
      // A source of a closed AudioContext cannot be stopped; it plays nothing.
    }
  }
}

function ignore(): void {}
