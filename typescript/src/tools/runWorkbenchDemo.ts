/**
 * Repeatable local demonstration of the NOLAN job workbench over the real HTTP
 * server, text path (no microphone):
 *
 *   node --import tsx src/tools/runWorkbenchDemo.ts
 *
 * It uses a fresh temporary data folder and one synthetic job, never your live
 * records. It boots the server, talks to it through the voice route, reads the
 * phone view, shuts the server down, boots a new one on the same folder and
 * asks where we got to. Nothing is sent anywhere. The folder is deleted at the end.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const dataDir = await mkdtemp(path.join(tmpdir(), "nolan-workbench-demo-"));
// Must be set before any store module resolves its data folder.
process.env.JARVIS_DATA_DIR = dataDir;
process.env.PERSISTENCE_PROVIDER = "json";
const token = randomBytes(24).toString("hex");
process.env.JARVIS_SERVICE_TOKEN = token;

const { createJarvisHttpApp } = await import("../http/app.js");
const { InMemoryNoteStore } = await import("../notes/inMemoryNoteStore.js");
const { JsonProjectStore } = await import("../projects/jsonProjectStore.js");

const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

async function boot(): Promise<{ base: string; close: () => Promise<void> }> {
  const app = await createJarvisHttpApp({ noteStore: new InMemoryNoteStore(), logger: false });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.getHttpServer().address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { base: `http://127.0.0.1:${port}`, close: () => app.close() };
}

async function talk(base: string, lines: readonly string[]): Promise<void> {
  const session = await fetch(`${base}/api/v1/voice/sessions`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ profile: "client" }),
  });
  const { sessionId } = (await session.json()) as { sessionId: string };
  for (const line of lines) {
    const response = await fetch(`${base}/api/v1/voice/sessions/${sessionId}/utterances`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ transcript: line, isFinal: true }),
    });
    const body = (await response.json()) as {
      dispatch: { decision: string; reply?: string; answer?: string };
    };
    console.log(`\nYOU:   ${line}`);
    console.log(
      `NOLAN: [${body.dispatch.decision}] ${body.dispatch.reply ?? body.dispatch.answer ?? ""}`,
    );
  }
}

try {
  await new JsonProjectStore().add({
    clientId: "demo-client",
    title: "Testerson back deck",
    status: "active",
    notes: "Client asked about a privacy screen.",
  });
  console.log(`Isolated data folder: ${dataDir}`);

  let server = await boot();
  console.log(`\n--- Server 1 at ${server.base} ---`);
  await talk(server.base, [
    "Nolan, what did we settle on for that deck?",
    "Nolan, make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.",
    "Nolan, actually make that six. What changed?",
    "Nolan, show me on my phone.",
    "Nolan, hold off sending.",
    "Morning, Nolan. What actually needs me today?",
  ]);
  const view = await fetch(`${server.base}/api/v1/workbench`, { headers: auth });
  const data = ((await view.json()) as { data: { draft: unknown } }).data.draft;
  console.log("\nPhone view (GET /api/v1/workbench, draft):");
  console.log(JSON.stringify(data, null, 2));
  await server.close();
  console.log("\n--- Server 1 stopped. Starting server 2 on the same data folder ---");

  server = await boot();
  await talk(server.base, ["Nolan, where did we get to?"]);
  await server.close();
} finally {
  await rm(dataDir, { recursive: true, force: true });
}
