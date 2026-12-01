/**
 * Owner-run close of stale Development missions. Run it yourself, in your own
 * interactive terminal, from the directory that holds `.env.local`:
 *
 *   npm run mission:close -- 530 550 551 552 --reason "Issues closed on GitHub; mission is stale"
 *
 * Lists the open missions, asks you to type a confirmation phrase, then asks
 * for the owner approval token at a hidden prompt. The token is never accepted
 * from arguments, the environment or a pipe. Each mission moves to ABORTED
 * through the governed abort transition, which still refuses a mission whose
 * merge is in flight or unreconciled.
 */

import { loadEnvFile } from "node:process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

import { readHiddenLine } from "../actions/ownerToolActionApproval.js";
import {
  MissionCloseError,
  createHttpMissionCloseTransport,
  parseMissionCloseArgs,
  runMissionClose,
} from "../development/missionCloseClient.js";
import { resolveJarvisMcpConfig } from "../mcp/config.js";

function loadLocalEnvironment(): void {
  try {
    loadEnvFile(".env.local");
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

function askVisible(prompt: string): Promise<string | null> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on("close", () => {
      if (!answered) resolve(null);
    });
    rl.question(prompt, (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
  });
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const args = parseMissionCloseArgs(argv);
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new MissionCloseError(
      "not-interactive",
      "Closing missions requires an interactive terminal on stdin and stdout.",
    );
  }
  loadLocalEnvironment();
  const api = resolveJarvisMcpConfig().api;
  const closed = await runMissionClose({
    missions: args.missions,
    reason: args.reason,
    transport: createHttpMissionCloseTransport({
      baseUrl: api.baseUrl,
      serviceToken: api.serviceToken,
    }),
    io: {
      write: (text) => process.stdout.write(`${text}\n`),
      confirm: askVisible,
      readSecret: (prompt) => readHiddenLine(prompt, process.stdin, process.stdout),
    },
  });
  if (closed < args.missions.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unexpected failure.";
    const code = error instanceof MissionCloseError ? ` [${error.code}]` : "";
    console.error(`Mission close did not complete${code}: ${message}`);
    process.exitCode = error instanceof MissionCloseError && error.code === "cancelled" ? 2 : 1;
  });
}
