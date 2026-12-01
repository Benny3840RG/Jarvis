import { GITHUB_API_ORIGIN } from "../development/githubReadEgress.js";
import type { HudDevelopmentStatus } from "../mcp/jarvisApiClient.js";

export type { HudDevelopmentStatus };

/**
 * Public repository the HUD's DEV STATUS plate reads. Unauthenticated, read-only
 * GETs on fixed paths of this one repository, sent through the read plane's
 * egress guard (api.github.com:443 only, redirects refused). No credential is used.
 */
export const HUD_GITHUB_REPOSITORY = "Benny3840RG/Jarvis";
/** Three unauthenticated calls per refresh, at most 12 refreshes an hour: well inside GitHub's 60/hour. */
export const DEVELOPMENT_STATUS_TTL_MS = 5 * 60_000;
const GITHUB_TIMEOUT_MS = 5_000;

type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export type DevelopmentStatusDeps = {
  fetch: FetchLike;
  repository: string;
  /** The commit this NOLAN runs (JARVIS_SOURCE_VERSION). */
  sourceVersion: string;
  now: () => Date;
};

type CheckRun = { name?: unknown; status?: unknown; conclusion?: unknown };

const FAILING_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
]);
const isCommitSha = (value: string): boolean => /^[0-9a-f]{7,40}$/i.test(value);

async function getJson(deps: DevelopmentStatusDeps, path: string): Promise<unknown> {
  const response = await deps.fetch(`${GITHUB_API_ORIGIN}/repos/${deps.repository}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "jarvis-hud",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return response.json();
}

export function summariseCheckRuns(runs: CheckRun[]): HudDevelopmentStatus["ci"] {
  if (!runs.length) return { state: "none", failing: [] };
  const failing = runs
    .filter((run) => run.status === "completed" && FAILING_CONCLUSIONS.has(String(run.conclusion)))
    .map((run) => String(run.name ?? "check"));
  if (failing.length) return { state: "failing", failing: [...new Set(failing)].sort() };
  if (runs.some((run) => run.status !== "completed")) return { state: "running", failing: [] };
  return { state: "passing", failing: [] };
}

/**
 * Reads `main`, its checks and the open pull request count from GitHub, and
 * compares `main` with the commit this NOLAN runs. Any failure is reported as
 * `error`, with the unread parts left null, never guessed.
 */
export async function readDevelopmentStatus(
  deps: DevelopmentStatusDeps,
): Promise<HudDevelopmentStatus> {
  const base: HudDevelopmentStatus = {
    repository: deps.repository,
    readAt: deps.now().toISOString(),
    deployed: { sha: deps.sourceVersion, matchesMain: null, behindBy: null },
    main: null,
    ci: null,
    openPullRequests: null,
  };
  try {
    const commit = (await getJson(deps, "/commits/main")) as {
      sha?: unknown;
      commit?: { message?: unknown; committer?: { date?: unknown } };
    };
    if (typeof commit.sha !== "string") throw new Error("GitHub returned no main commit");
    const mainSha = commit.sha;
    base.main = {
      sha: mainSha,
      title: String(commit.commit?.message ?? "").split("\n")[0] ?? "",
      committedAt: String(commit.commit?.committer?.date ?? ""),
    };
    const [checks, pulls] = await Promise.all([
      getJson(deps, `/commits/${mainSha}/check-runs?per_page=100`) as Promise<{
        check_runs?: CheckRun[];
      }>,
      getJson(deps, "/pulls?state=open&per_page=100") as Promise<unknown[]>,
    ]);
    base.ci = summariseCheckRuns(Array.isArray(checks.check_runs) ? checks.check_runs : []);
    base.openPullRequests = Array.isArray(pulls) ? pulls.length : null;
    if (!isCommitSha(deps.sourceVersion)) return base;
    if (mainSha.toLowerCase().startsWith(deps.sourceVersion.toLowerCase())) {
      base.deployed = { sha: deps.sourceVersion, matchesMain: true, behindBy: 0 };
    } else {
      // It differs from main either way; only the distance needs the compare call.
      base.deployed = { sha: deps.sourceVersion, matchesMain: false, behindBy: null };
      try {
        const compare = (await getJson(deps, `/compare/${deps.sourceVersion}...${mainSha}`)) as {
          ahead_by?: unknown;
        };
        if (typeof compare.ahead_by === "number") base.deployed.behindBy = compare.ahead_by;
      } catch {
        // Unknown distance (e.g. a commit GitHub does not have); "not main" still stands.
      }
    }
    return base;
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : "GitHub could not be read" };
  }
}

/** Serves the last reading until it is `ttlMs` old; one read at a time. */
export function cachedReader<T>(
  read: () => Promise<T>,
  ttlMs: number,
  now: () => number = Date.now,
) {
  let last: { at: number; value: T } | null = null;
  let inFlight: Promise<T> | null = null;
  return async (): Promise<T> => {
    if (last && now() - last.at < ttlMs) return last.value;
    if (!inFlight) {
      inFlight = read()
        .then((value) => {
          last = { at: now(), value };
          return value;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    return inFlight;
  };
}
