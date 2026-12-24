/**
 * McpCapabilityGuard — a per-session allow-list over the MCP tool surface
 * (roadmap PR E, toward AUTH-INV-03 "MCP cannot bypass ΩΣ").
 *
 * A session may invoke only the tools its granted capability set names, and
 * nothing else. The guard fails closed: an unknown tool, a tool outside the
 * grant, and an empty grant all deny. It is a pure decision function with no
 * ambient authority — it decides allow/deny; it does not itself call, approve,
 * or execute anything.
 *
 * It cannot widen the MCP surface. The universe of grantable tools is exactly
 * the keys of `MCP_TOOL_OPERATIONS` — the declared tool→operation map that
 * `tests/mcpOperationContract.test.ts` already holds to a strict subset of the
 * OpenAPI operator API, and that `tests/authorityContract.test.ts` proves
 * carries no approve/execute/revoke/merge/deploy operation. So a grant can
 * never name an operation MCP does not already expose, let alone an authority
 * operation. Constructing a guard with an unknown tool name throws rather than
 * silently ignoring it, so a typo'd or stale grant is a loud configuration
 * error, not a quiet hole.
 *
 * Enforced at the HTTP entrypoint: `startJarvisMcpHttpServer` builds a guard
 * from `JARVIS_MCP_CAPABILITIES` and `JARVIS_MCP_PROFILE`, and
 * `bindCapabilityGuard` leaves every tool outside it unregistered. There is no
 * per-session grant yet; the grant is per deployment.
 */
import { type McpToolProfile } from "./config.js";
import { MCP_TOOL_OPERATIONS } from "./operationContract.js";

// The complete set of tools a capability grant may name: the declared MCP
// surface. Kept module-private and never exported — an exported `Set` (even
// typed `ReadonlySet`) is only read-only to TypeScript and could be mutated at
// runtime with `.add()`/`.clear()`, which would defeat the invariant that the
// grantable universe is exactly the declared surface. Membership is exposed
// through `isGrantableMcpTool` / `grantableMcpTools` instead.
const GRANTABLE_MCP_TOOLS: ReadonlySet<string> = new Set(Object.keys(MCP_TOOL_OPERATIONS));

// Tools that only read: every declared operation is a GET. Derived from the
// operation contract, so a new write tool can never land in this set by default.
const READ_ONLY_MCP_TOOLS: ReadonlySet<string> = new Set(
  Object.entries(MCP_TOOL_OPERATIONS)
    .filter(([, operations]) => operations.every((operation) => operation.method === "GET"))
    .map(([tool]) => tool),
);

/** The read-only MCP tools as a fresh sorted array — never the backing set. */
export function readOnlyMcpTools(): string[] {
  return [...READ_ONLY_MCP_TOOLS].sort();
}

/** Whether `tool` is part of the declared, grantable MCP surface. */
export function isGrantableMcpTool(tool: string): boolean {
  return GRANTABLE_MCP_TOOLS.has(tool);
}

/** The grantable MCP tools as a fresh sorted array — never the backing set. */
export function grantableMcpTools(): string[] {
  return [...GRANTABLE_MCP_TOOLS].sort();
}

export type McpCapabilityDecision =
  | Readonly<{ allowed: true }>
  | Readonly<{ allowed: false; reason: "unknown-tool" | "not-granted" }>;

export class McpCapabilityGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpCapabilityGuardError";
  }
}

export class McpCapabilityGuard {
  private readonly granted: ReadonlySet<string>;

  constructor(grantedTools: Iterable<string>) {
    const granted = new Set<string>();
    for (const tool of grantedTools) {
      if (!GRANTABLE_MCP_TOOLS.has(tool)) {
        throw new McpCapabilityGuardError(
          `Cannot grant unknown MCP tool "${tool}"; it is not part of the declared MCP surface.`,
        );
      }
      granted.add(tool);
    }
    this.granted = granted;
  }

  /** Decide whether this session may invoke `tool`. Fail closed on anything unrecognized. */
  decide(tool: string): McpCapabilityDecision {
    if (!GRANTABLE_MCP_TOOLS.has(tool)) return { allowed: false, reason: "unknown-tool" };
    if (!this.granted.has(tool)) return { allowed: false, reason: "not-granted" };
    return { allowed: true };
  }

  allows(tool: string): boolean {
    return this.decide(tool).allowed;
  }

  /** The granted tools, as a sorted array — for evidence/logging, never mutation. */
  grantedTools(): string[] {
    return [...this.granted].sort();
  }
}

/**
 * Resolve the deployment's static capability ceiling into a concrete grant set
 * to feed a guard. An unset `capabilities` means the whole declared surface is
 * granted (behaviour unchanged from before any allowlist), so a deployment only
 * narrows the surface by opting in. Every configured entry must be a grantable
 * tool — an unknown one throws rather than being silently ignored.
 *
 * This is the static half of the eventual
 * `effectiveGrant = configuredCeiling ∩ sessionGrant`: a later session-scoped
 * grant can only ever narrow what this returns, never widen it.
 */
export function resolveMcpCapabilityGrant(
  capabilities?: readonly string[],
  profile: McpToolProfile = "full",
): string[] {
  if (capabilities === undefined) {
    return profile === "read-only" ? readOnlyMcpTools() : grantableMcpTools();
  }
  for (const tool of capabilities) {
    if (!isGrantableMcpTool(tool)) {
      throw new McpCapabilityGuardError(
        `Configured MCP capability "${tool}" is not part of the declared MCP surface.`,
      );
    }
    if (profile === "read-only" && !READ_ONLY_MCP_TOOLS.has(tool)) {
      throw new McpCapabilityGuardError(
        `Configured MCP capability "${tool}" is a write tool; JARVIS_MCP_PROFILE=read-only cannot grant it.`,
      );
    }
  }
  return [...new Set(capabilities)];
}
