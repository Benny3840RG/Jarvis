import type { Preference, PreferenceStore } from "../preferences/preference.js";

/**
 * What NOLAN remembers from one conversation to the next (owner request,
 * 25 Dec 2026). Each memory is one short fact Benny told him, kept in the
 * existing preference store under its own category, so it is durable, backed up
 * and visible through the preferences API. NOLAN can only change memories in
 * that category; other saved preferences are read-only to him.
 */
export const VOICE_MEMORY_CATEGORY = "nolan-memory";
export const MAX_VOICE_MEMORIES = 200;
export const MAX_MEMORY_TOPIC_CHARS = 60;
export const MAX_MEMORY_FACT_CHARS = 300;
const READ_TIMEOUT_MS = 2_000;
/** Follow-up questions reuse the last read; a change made elsewhere shows up within a minute. */
const CACHE_MS = 60_000;

export type VoiceMemoryItem = Readonly<{ topic: string; fact: string; savedAt: number }>;
export type VoiceMemoryChange = Readonly<{ ok: boolean; message: string }>;

/** One conversation turn's view of memory. */
export type VoiceMemoryTurn = Readonly<{
  /** Null when the store could not be read: say so, and change nothing. */
  items: readonly VoiceMemoryItem[] | null;
  remember: (topic: string, fact: string) => Promise<VoiceMemoryChange>;
  forget: (topic: string) => Promise<VoiceMemoryChange>;
}>;

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const sameTopic = (a: string, b: string) => clean(a).toLowerCase() === clean(b).toLowerCase();
const isMemory = (entry: Preference) => entry.category === VOICE_MEMORY_CATEGORY;

/** Card, account and key-like values never belong in a memory that is sent with every question. */
function looksSecret(text: string): boolean {
  return (
    /(?:\d[ -]?){12,}/.test(text) ||
    /\b(?:password|passcode|pass phrase|passphrase|pin(?: number| code)?|cvv|api key|secret key)\b/i.test(
      text,
    ) ||
    /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/.test(text)
  );
}

export class VoiceMemory {
  #cache: { entries: Preference[]; at: number } | null = null;

  constructor(
    private readonly store: PreferenceStore,
    private readonly clock: () => number = Date.now,
    private readonly readTimeoutMs = READ_TIMEOUT_MS,
  ) {}

  async #read(): Promise<Preference[] | null> {
    const now = this.clock();
    if (this.#cache && now - this.#cache.at < CACHE_MS) return this.#cache.entries;
    let timer: NodeJS.Timeout | undefined;
    try {
      const entries = await Promise.race([
        this.store.list(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Memory read timed out.")), this.readTimeoutMs);
        }),
      ]);
      this.#cache = { entries, at: now };
      return entries;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Start a turn. `live` is re-checked before every write, as it is for every read-only query. */
  async turn(live: () => boolean): Promise<VoiceMemoryTurn> {
    const entries = await this.#read();
    const change = async (
      work: (memories: Preference[]) => Promise<VoiceMemoryChange>,
    ): Promise<VoiceMemoryChange> => {
      if (!live()) return { ok: false, message: "Not done: the conversation has ended." };
      try {
        // Never decide from the cached copy: read what is saved right now.
        this.#cache = null;
        const current = await this.#read();
        if (!current || !live())
          return { ok: false, message: "Not done: memory could not be read." };
        return await work(current.filter(isMemory));
      } catch {
        return { ok: false, message: "Not confirmed: the memory store failed." };
      } finally {
        this.#cache = null;
      }
    };
    return {
      items: entries
        ? [...entries]
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, MAX_VOICE_MEMORIES)
            .map((entry) => ({
              topic: clean(entry.key).slice(0, MAX_MEMORY_TOPIC_CHARS),
              fact: clean(entry.value).slice(0, MAX_MEMORY_FACT_CHARS),
              savedAt: entry.updatedAt,
            }))
        : null,
      remember: (rawTopic, rawFact) =>
        change(async (memories) => {
          const topic = clean(rawTopic);
          const fact = clean(rawFact);
          if (!topic || !fact) return { ok: false, message: "Not saved: nothing to remember." };
          if (topic.length > MAX_MEMORY_TOPIC_CHARS || fact.length > MAX_MEMORY_FACT_CHARS)
            return { ok: false, message: "Not saved: too long. Shorten it and try once more." };
          if (looksSecret(`${topic} ${fact}`))
            return {
              ok: false,
              message: "Not saved: passwords, PINs, keys and card numbers are never remembered.",
            };
          const existing = memories.find((entry) => sameTopic(entry.key, topic));
          if (existing) {
            const updated = await this.store.update(existing.id, { value: fact });
            return updated
              ? { ok: true, message: `Saved, replacing: ${existing.value}` }
              : { ok: false, message: "Not saved: that memory changed. Try again." };
          }
          if (memories.length >= MAX_VOICE_MEMORIES)
            return {
              ok: false,
              message: "Not saved: memory is full. Something must be forgotten.",
            };
          await this.store.add({ key: topic, value: fact, category: VOICE_MEMORY_CATEGORY });
          return { ok: true, message: "Saved." };
        }),
      forget: (topic) =>
        change(async (memories) => {
          const matches = memories.filter((entry) => sameTopic(entry.key, topic));
          if (!matches.length)
            return { ok: false, message: "Nothing forgotten: no memory has that exact topic." };
          for (const entry of matches) await this.store.remove(entry.id);
          return { ok: true, message: `Forgotten: ${matches.map((m) => m.value).join("; ")}` };
        }),
    };
  }
}
