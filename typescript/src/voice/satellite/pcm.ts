/**
 * Raw audio helpers for the always-listening NOLAN satellite.
 *
 * The satellite captures 16 kHz, mono, signed 16-bit little-endian PCM (what
 * `arecord -f S16_LE -r 16000 -c 1 -t raw` writes, and what whisper.cpp
 * expects). Nothing here touches a device; it only measures and wraps bytes.
 */

export const SAMPLE_RATE = 16_000;
export const BYTES_PER_SAMPLE = 2;

/** The quietest level reported; digital silence is clamped to this. */
export const SILENCE_DBFS = -100;

/** Bytes of PCM for a duration at the satellite's sample format. */
export function msToBytes(ms: number, sampleRate: number = SAMPLE_RATE): number {
  const samples = Math.round((ms * sampleRate) / 1000);
  return samples * BYTES_PER_SAMPLE;
}

/** Duration in milliseconds of a PCM buffer at the satellite's sample format. */
export function bytesToMs(bytes: number, sampleRate: number = SAMPLE_RATE): number {
  return (Math.floor(bytes / BYTES_PER_SAMPLE) * 1000) / sampleRate;
}

/**
 * Root-mean-square level of a PCM frame in dBFS (0 is full scale). An empty or
 * silent frame reports {@link SILENCE_DBFS}. A trailing odd byte is ignored.
 */
export function frameLevelDbfs(frame: Buffer): number {
  const samples = Math.floor(frame.length / BYTES_PER_SAMPLE);
  if (samples === 0) return SILENCE_DBFS;
  let sumSquares = 0;
  for (let i = 0; i < samples; i += 1) {
    const sample = frame.readInt16LE(i * BYTES_PER_SAMPLE) / 32768;
    sumSquares += sample * sample;
  }
  const rms = Math.sqrt(sumSquares / samples);
  if (rms <= 0) return SILENCE_DBFS;
  return Math.max(SILENCE_DBFS, 20 * Math.log10(rms));
}

/** Wraps mono 16-bit PCM in a canonical 44-byte RIFF/WAVE header. */
export function encodeWav(pcm: Buffer, sampleRate: number = SAMPLE_RATE): Buffer {
  const dataLength = pcm.length - (pcm.length % BYTES_PER_SAMPLE);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // audio format: PCM
  header.writeUInt16LE(1, 22); // channels: mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * BYTES_PER_SAMPLE, 28); // byte rate
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32); // block align
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34); // bits per sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataLength, 40);
  return Buffer.concat([header, pcm.subarray(0, dataLength)]);
}
