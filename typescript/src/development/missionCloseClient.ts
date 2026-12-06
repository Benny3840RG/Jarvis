/**
 * Owner-run client for closing stale Development missions. The approval token
 * is typed at a hidden prompt, sent once in the request body, and never echoed,
 * logged or accepted from arguments or the environment.
 */

export class MissionCloseError extends Error {
  constructor(
    readonly code:
      "usage" | "not-interactive" | "not-found" | "cancelled" | "refused" | "transport",
    message: string,
  ) {
    super(message);
  }
}

export interface OpenMission {
  readonly subjectId: string;
  readonly label: string;
  readonly state: string;
  readonly updatedAt: string;
}

export interface MissionCloseTransport {
  listOpenMissions(): Promise<OpenMission[]>;
  abort(input: {
    subjectId: string;
    reason: string;
    approvalToken: string;
  }): Promise<{ state: string }>;
}

export interface MissionCloseIo {
  write(text: string): void;
  confirm(prompt: string): Promise<string | null>;
  readSecret(prompt: string): Promise<string | null>;
}

export function parseMissionCloseArgs(argv: readonly string[]): {
  missions: string[];
  reason: string;
} {
  const missions: string[] = [];
  let reason: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--reason") {
      reason = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--")) {
      throw new MissionCloseError("usage", `Unknown option ${arg}.`);
    } else {
      missions.push(arg);
    }
  }
  if (!missions.length || !reason?.trim()) {
    throw new MissionCloseError(
      "usage",
      'Usage: npm run mission:close -- <number|subjectId>... --reason "why it is being closed"',
    );
  }
  return { missions, reason: reason.trim() };
}

/** `838`, `#838` or an exact subject ID. */
export function resolveMission(arg: string, open: readonly OpenMission[]): OpenMission {
  const wanted = arg.trim();
  const label = /^#?\d{1,9}$/.test(wanted) ? `#${wanted.replace(/^#/, "")}` : undefined;
  const match = open.find((mission) =>
    label ? mission.label === label : mission.subjectId === wanted,
  );
  if (!match) {
    throw new MissionCloseError(
      "not-found",
      `${wanted} is not an open development mission. Open: ${open.map((m) => m.label).join(", ") || "none"}.`,
    );
  }
  return match;
}

export async function runMissionClose(input: {
  missions: readonly string[];
  reason: string;
  transport: MissionCloseTransport;
  io: MissionCloseIo;
}): Promise<number> {
  const open = await input.transport.listOpenMissions();
  const targets = input.missions.map((arg) => resolveMission(arg, open));
  input.io.write("About to close these development missions (state → ABORTED):");
  for (const mission of targets) {
    input.io.write(`  ${mission.label}  ${mission.state}  last moved ${mission.updatedAt}`);
  }
  input.io.write(`Reason recorded: ${input.reason}`);
  const phrase = `CLOSE ${targets.length}`;
  const typed = await input.io.confirm(`Type "${phrase}" to continue: `);
  if (typed?.trim() !== phrase) throw new MissionCloseError("cancelled", "Nothing was closed.");
  const approvalToken = await input.io.readSecret("Owner approval token: ");
  if (!approvalToken) throw new MissionCloseError("cancelled", "Nothing was closed.");
  let closed = 0;
  for (const mission of targets) {
    try {
      const result = await input.transport.abort({
        subjectId: mission.subjectId,
        reason: input.reason,
        approvalToken,
      });
      input.io.write(`  ${mission.label} → ${result.state}`);
      closed += 1;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unexpected failure.";
      input.io.write(`  ${mission.label} not closed: ${message}`);
    }
  }
  input.io.write(`${closed} of ${targets.length} closed.`);
  return closed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLoopback(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

export function createHttpMissionCloseTransport(options: {
  baseUrl: URL;
  serviceToken: string;
  fetch?: typeof fetch;
}): MissionCloseTransport {
  if (!isLoopback(options.baseUrl.hostname)) {
    throw new MissionCloseError(
      "transport",
      "The mission close client only talks to a loopback Jarvis API.",
    );
  }
  const fetchImpl = options.fetch ?? fetch;
  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, options.baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.serviceToken}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
    } catch {
      throw new MissionCloseError("transport", "The Jarvis API could not be reached.");
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail =
        isRecord(payload) && typeof payload.detail === "string"
          ? payload.detail.slice(0, 300)
          : `HTTP ${response.status}`;
      throw new MissionCloseError("refused", detail);
    }
    return payload;
  }
  return {
    async listOpenMissions() {
      const payload = await call("GET", "/api/v1/development/live-work");
      const data = isRecord(payload) && isRecord(payload.data) ? payload.data : {};
      if (Array.isArray(data.openMissions)) return data.openMissions as OpenMission[];
      const pipeline = isRecord(data.pipeline) ? data.pipeline : null;
      if (pipeline && pipeline.missionInFlight === true && typeof pipeline.subjectId === "string") {
        const issue = /:(\d{1,9})$/.exec(pipeline.subjectId);
        return [
          {
            subjectId: pipeline.subjectId,
            label: issue ? `#${issue[1]}` : pipeline.subjectId,
            state: String(pipeline.state ?? "unknown"),
            updatedAt: String(pipeline.updatedAt ?? "unknown"),
          },
        ];
      }
      return [];
    },
    async abort({ subjectId, reason, approvalToken }) {
      const payload = await call(
        "POST",
        `/api/v1/development/missions/${encodeURIComponent(subjectId)}/abort`,
        { approvalToken, reason },
      );
      const data = isRecord(payload) && isRecord(payload.data) ? payload.data : {};
      return { state: String(data.state ?? "unknown") };
    },
  };
}
