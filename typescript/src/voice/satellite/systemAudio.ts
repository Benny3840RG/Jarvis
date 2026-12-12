/**
 * Operating-system audio for the NOLAN satellite: the microphone through a
 * capture command (ALSA `arecord` by default) and replies through a player
 * command (`mpg123`) with a local text-to-speech fallback (`espeak-ng`).
 *
 * Commands are run directly, never through a shell, and spoken text is passed
 * as one argument, so nothing heard or said can become a command.
 */

import { spawn } from "node:child_process";

import { SAMPLE_RATE } from "./pcm.js";
import type { SatelliteSpeaker } from "./satellite.js";

/** 16 kHz mono signed 16-bit raw PCM on stdout. `-D <device>` picks a mic. */
export function defaultCaptureCommand(device?: string): string[] {
  const command = [
    "arecord",
    "-q",
    "-t",
    "raw",
    "-f",
    "S16_LE",
    "-r",
    String(SAMPLE_RATE),
    "-c",
    "1",
  ];
  if (device) command.push("-D", device);
  return command;
}

export const DEFAULT_PLAYER_COMMAND: readonly string[] = Object.freeze(["mpg123", "-q", "-"]);
export const DEFAULT_TTS_COMMAND: readonly string[] = Object.freeze(["espeak-ng"]);

/** Runs a command to completion, writing `stdin` if given. Resolves its exit code. */
export type CommandRunner = (argv: readonly string[], stdin?: Buffer) => Promise<number>;

export const runCommand: CommandRunner = (argv, stdin) =>
  new Promise((resolve, reject) => {
    const [command, ...args] = argv;
    if (!command) {
      reject(new Error("No command configured."));
      return;
    }
    const child = spawn(command, args, { stdio: [stdin ? "pipe" : "ignore", "ignore", "ignore"] });
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
    if (stdin && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(stdin);
    }
  });

export type CommandSpeakerOptions = Readonly<{
  /** NOLAN's own voice as MP3 (from Jarvis), or null to use the local voice. */
  fetchAudio?: (text: string) => Promise<Buffer | null>;
  playerCommand?: readonly string[];
  /** Local voice; the text is appended as the last argument. */
  ttsCommand?: readonly string[];
  run?: CommandRunner;
}>;

/** Plays NOLAN's voice when Jarvis has one, otherwise speaks with the local voice. */
export class CommandSpeaker implements SatelliteSpeaker {
  readonly #fetchAudio: (text: string) => Promise<Buffer | null>;
  readonly #player: readonly string[];
  readonly #tts: readonly string[];
  readonly #run: CommandRunner;

  constructor(options: CommandSpeakerOptions = {}) {
    this.#fetchAudio = options.fetchAudio ?? (async () => null);
    this.#player = options.playerCommand ?? DEFAULT_PLAYER_COMMAND;
    this.#tts = options.ttsCommand ?? DEFAULT_TTS_COMMAND;
    this.#run = options.run ?? runCommand;
  }

  async say(text: string): Promise<void> {
    const line = text.trim();
    if (!line) return;
    let audio: Buffer | null = null;
    try {
      audio = await this.#fetchAudio(line);
    } catch {
      audio = null;
    }
    if (audio && this.#player.length > 0) {
      try {
        if ((await this.#run(this.#player, audio)) === 0) return;
      } catch {
        // Player missing or failed: fall through to the local voice.
      }
    }
    if (this.#tts.length === 0) throw new Error("No voice is available to speak the reply.");
    const code = await this.#run([...this.#tts, line]);
    if (code !== 0) throw new Error(`The local voice exited with code ${code}.`);
  }
}

export type CaptureProcess = Readonly<{
  stdout: NodeJS.ReadableStream | null;
  once(event: "close", listener: (code: number | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  kill(): unknown;
}>;

export type CaptureSpawn = (command: string, args: readonly string[]) => CaptureProcess;

export type CommandAudioSourceOptions = Readonly<{
  command: readonly string[];
  spawn?: CaptureSpawn;
  /** Wait before restarting a capture command that stopped. */
  restartDelayMs?: number;
  onError?: (message: string) => void;
}>;

const defaultCaptureSpawn: CaptureSpawn = (command, args) =>
  spawn(command, [...args], { stdio: ["ignore", "pipe", "ignore"] });

/** Streams microphone PCM from a capture command, restarting it if it stops. */
export class CommandAudioSource {
  readonly #command: readonly string[];
  readonly #spawn: CaptureSpawn;
  readonly #restartDelayMs: number;
  readonly #onError: (message: string) => void;
  #child: CaptureProcess | null = null;
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(options: CommandAudioSourceOptions) {
    if (options.command.length === 0) throw new Error("A capture command is required.");
    this.#command = options.command;
    this.#spawn = options.spawn ?? defaultCaptureSpawn;
    this.#restartDelayMs = options.restartDelayMs ?? 2_000;
    this.#onError = options.onError ?? (() => undefined);
  }

  start(onAudio: (chunk: Buffer) => void): void {
    if (this.#running) return;
    this.#running = true;
    this.#launch(onAudio);
  }

  stop(): void {
    this.#running = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const child = this.#child;
    this.#child = null;
    child?.kill();
  }

  #launch(onAudio: (chunk: Buffer) => void): void {
    const [command, ...args] = this.#command;
    const child = this.#spawn(command as string, args);
    this.#child = child;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (this.#child === child) onAudio(chunk);
    });
    const restart = (why: string) => {
      if (this.#child !== child) return;
      this.#child = null;
      if (!this.#running) return;
      this.#onError(why);
      this.#timer = setTimeout(() => {
        this.#timer = null;
        if (this.#running) this.#launch(onAudio);
      }, this.#restartDelayMs);
    };
    child.once("error", (error) => restart(`Microphone capture failed: ${error.message}`));
    child.once("close", (code) =>
      restart(`Microphone capture stopped (exit ${code ?? "signal"}).`),
    );
  }
}
