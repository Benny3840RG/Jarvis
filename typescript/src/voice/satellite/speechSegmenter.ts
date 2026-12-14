/**
 * Energy-based speech segmenter for the always-listening NOLAN satellite.
 *
 * Audio arrives in chunks of any size. The segmenter cuts it into fixed frames,
 * tracks the room's noise floor while nobody is talking, and returns one PCM
 * buffer per spoken phrase: from a little before the speech started until a
 * stretch of silence ends it. Only those phrases are transcribed, so the speech
 * recogniser is idle while the room is quiet.
 *
 * It is deliberately simple and deterministic, so it can be tested with
 * synthetic audio. It decides nothing about wake words or commands.
 */

import { BYTES_PER_SAMPLE, frameLevelDbfs, SAMPLE_RATE } from "./pcm.js";

export type SpeechSegmenterOptions = Readonly<{
  sampleRate?: number;
  /** Analysis frame length. */
  frameMs?: number;
  /** A frame counts as speech when it is this many dB above the noise floor. */
  startMarginDb?: number;
  /** A frame quieter than this is never speech, whatever the noise floor. */
  absoluteFloorDbfs?: number;
  /** Consecutive speech frames needed before a phrase starts. */
  startFrames?: number;
  /** Silence that ends a phrase. Long enough for "Nolan … add a task". */
  silenceMs?: number;
  /** Phrases with less speech than this are dropped (clicks, coughs). */
  minSpeechMs?: number;
  /** A phrase is cut off at this length even if speech continues. */
  maxSegmentMs?: number;
  /** Audio kept from just before speech was detected. */
  preRollMs?: number;
}>;

const DEFAULTS = {
  sampleRate: SAMPLE_RATE,
  frameMs: 30,
  startMarginDb: 12,
  absoluteFloorDbfs: -55,
  startFrames: 3,
  silenceMs: 900,
  minSpeechMs: 300,
  maxSegmentMs: 12_000,
  preRollMs: 300,
} as const;

/** Noise floor bounds: a dead-silent or very loud room cannot drag it anywhere absurd. */
const MIN_NOISE_FLOOR_DBFS = -90;
const MAX_NOISE_FLOOR_DBFS = -25;
/** How quickly the noise floor follows the room (per quiet frame). */
const NOISE_FLOOR_ADAPT = 0.05;
/**
 * The floor falls much faster than it rises, so a stream that starts mid-speech
 * (floor seeded at the speech level) recovers within a few quiet frames.
 */
const NOISE_FLOOR_FALL = 0.5;
/**
 * During a phrase, a window this long whose loudest and quietest frames are within
 * STEADY_SPREAD_DB is taken as a steadier, louder background (a fan or TV came on),
 * not speech, and the floor rises to it so the phrase can end on time. Speech rises
 * and falls between syllables by more than that, so it never moves the floor.
 */
const SPEECH_FLOOR_WINDOW_MS = 3000;
const STEADY_SPREAD_DB = 6;

export class SpeechSegmenter {
  readonly #frameBytes: number;
  readonly #frameMs: number;
  readonly #startMarginDb: number;
  readonly #absoluteFloorDbfs: number;
  readonly #startFrames: number;
  readonly #silenceFrames: number;
  readonly #minSpeechFrames: number;
  readonly #maxSegmentFrames: number;
  readonly #preRollFrames: number;
  readonly #speechFloorFrames: number;

  #carry: Buffer = Buffer.alloc(0);
  /** Levels of the latest frames of the phrase in progress, newest last. */
  #phraseLevels: number[] = [];
  #noiseFloor: number | null = null;
  #preRoll: Buffer[] = [];
  #voiceRun = 0;
  #speaking = false;
  #segment: Buffer[] = [];
  #speechFrames = 0;
  #silenceRun = 0;

  constructor(options: SpeechSegmenterOptions = {}) {
    const sampleRate = options.sampleRate ?? DEFAULTS.sampleRate;
    const frameMs = options.frameMs ?? DEFAULTS.frameMs;
    if (!Number.isFinite(frameMs) || frameMs <= 0) throw new Error("frameMs must be positive.");
    const frameSamples = Math.round((frameMs * sampleRate) / 1000);
    if (frameSamples < 1) throw new Error("frameMs is too short for the sample rate.");
    const frames = (ms: number) => Math.max(1, Math.ceil(ms / frameMs));
    this.#frameMs = frameMs;
    this.#frameBytes = frameSamples * BYTES_PER_SAMPLE;
    this.#startMarginDb = options.startMarginDb ?? DEFAULTS.startMarginDb;
    this.#absoluteFloorDbfs = options.absoluteFloorDbfs ?? DEFAULTS.absoluteFloorDbfs;
    this.#startFrames = Math.max(1, Math.round(options.startFrames ?? DEFAULTS.startFrames));
    this.#silenceFrames = frames(options.silenceMs ?? DEFAULTS.silenceMs);
    this.#speechFloorFrames = frames(SPEECH_FLOOR_WINDOW_MS);
    this.#minSpeechFrames = frames(options.minSpeechMs ?? DEFAULTS.minSpeechMs);
    // Round down so a phrase never runs past the cap whisper is sized for.
    this.#maxSegmentFrames = Math.max(
      1,
      Math.floor((options.maxSegmentMs ?? DEFAULTS.maxSegmentMs) / frameMs),
    );
    this.#preRollFrames = Math.max(
      this.#startFrames,
      Math.ceil((options.preRollMs ?? DEFAULTS.preRollMs) / frameMs),
    );
  }

  /** Current noise floor estimate in dBFS, or null before any audio. */
  get noiseFloorDbfs(): number | null {
    return this.#noiseFloor;
  }

  /** True while a phrase is being collected. */
  get speaking(): boolean {
    return this.#speaking;
  }

  /** Feed captured audio; returns every phrase that finished inside it. */
  push(chunk: Buffer): Buffer[] {
    const finished: Buffer[] = [];
    const data = this.#carry.length > 0 ? Buffer.concat([this.#carry, chunk]) : chunk;
    let offset = 0;
    while (data.length - offset >= this.#frameBytes) {
      // Copy: the caller may reuse its chunk buffer.
      const frame = Buffer.from(data.subarray(offset, offset + this.#frameBytes));
      offset += this.#frameBytes;
      const segment = this.#frame(frame);
      if (segment) finished.push(segment);
    }
    this.#carry = Buffer.from(data.subarray(offset));
    return finished;
  }

  /**
   * Drop any phrase in progress and buffered audio, keeping the noise floor.
   * The satellite calls this around NOLAN's own replies so it never transcribes itself.
   */
  reset(): void {
    this.#carry = Buffer.alloc(0);
    this.#preRoll = [];
    this.#voiceRun = 0;
    this.#endPhrase();
  }

  #frame(frame: Buffer): Buffer | null {
    const level = frameLevelDbfs(frame);
    if (this.#noiseFloor === null) this.#noiseFloor = clampFloor(level);
    const threshold = Math.max(this.#absoluteFloorDbfs, this.#noiseFloor + this.#startMarginDb);
    const voiced = level > threshold;

    if (!this.#speaking) {
      this.#preRoll.push(frame);
      if (this.#preRoll.length > this.#preRollFrames) this.#preRoll.shift();
      if (voiced) {
        this.#voiceRun += 1;
      } else {
        this.#voiceRun = 0;
        const rate = level < this.#noiseFloor ? NOISE_FLOOR_FALL : NOISE_FLOOR_ADAPT;
        this.#noiseFloor = clampFloor(this.#noiseFloor + (level - this.#noiseFloor) * rate);
      }
      if (this.#voiceRun >= this.#startFrames) {
        this.#speaking = true;
        this.#segment = this.#preRoll;
        this.#preRoll = [];
        this.#speechFrames = this.#voiceRun;
        this.#silenceRun = 0;
        this.#voiceRun = 0;
      }
      return null;
    }

    this.#segment.push(frame);
    this.#followRisingFloor(level);
    if (voiced) {
      this.#speechFrames += 1;
      this.#silenceRun = 0;
    } else {
      this.#silenceRun += 1;
    }
    if (this.#silenceRun >= this.#silenceFrames || this.#segment.length >= this.#maxSegmentFrames) {
      const keep = this.#speechFrames >= this.#minSpeechFrames;
      const audio = keep ? Buffer.concat(this.#segment) : null;
      this.#endPhrase();
      return audio;
    }
    return null;
  }

  /** Raise the floor to a steady, louder background that has lasted the whole window. */
  #followRisingFloor(level: number): void {
    this.#phraseLevels.push(level);
    if (this.#phraseLevels.length > this.#speechFloorFrames) this.#phraseLevels.shift();
    if (this.#phraseLevels.length < this.#speechFloorFrames || this.#noiseFloor === null) return;
    const quietest = Math.min(...this.#phraseLevels);
    const loudest = Math.max(...this.#phraseLevels);
    if (loudest - quietest > STEADY_SPREAD_DB) return;
    if (quietest > this.#noiseFloor) this.#noiseFloor = clampFloor(quietest);
  }

  #endPhrase(): void {
    this.#phraseLevels = [];
    this.#speaking = false;
    this.#segment = [];
    this.#speechFrames = 0;
    this.#silenceRun = 0;
  }

  /** Length of one analysis frame in milliseconds. */
  get frameMs(): number {
    return this.#frameMs;
  }
}

function clampFloor(level: number): number {
  return Math.min(MAX_NOISE_FLOOR_DBFS, Math.max(MIN_NOISE_FLOOR_DBFS, level));
}
