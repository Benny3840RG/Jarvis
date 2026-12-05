import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { evaluateTailnetRequest, tailnetOwnerLoginsFromEnv } from "../src/http/tailnetAccess.js";

describe("tailnet access policy", () => {
  const owners = new Set(["benny3840@github"]);

  it("treats a request with no proxy markers as local", () => {
    assert.deepEqual(evaluateTailnetRequest({ host: "127.0.0.1:3000" }, owners), {
      allowed: true,
      via: "local",
    });
  });

  it("treats any proxy marker as proxied", () => {
    for (const name of [
      "x-forwarded-for",
      "x-forwarded-host",
      "x-forwarded-proto",
      "forwarded",
      "tailscale-headers-info",
      "tailscale-user-name",
    ]) {
      assert.deepEqual(evaluateTailnetRequest({ [name]: "x" }, null), {
        allowed: false,
        reason: "anonymous-proxied",
      });
    }
  });

  it("admits a proxied owner login, case-insensitively", () => {
    assert.deepEqual(
      evaluateTailnetRequest(
        { "x-forwarded-for": "100.64.0.7", "tailscale-user-login": " Benny3840@GitHub " },
        owners,
      ),
      { allowed: true, via: "tailnet", login: "benny3840@github" },
    );
  });

  it("admits any signed-in login when no owners are configured", () => {
    const decision = evaluateTailnetRequest(
      { "x-forwarded-for": "100.64.0.7", "tailscale-user-login": "someone@github" },
      null,
    );
    assert.equal(decision.allowed, true);
  });

  it("refuses other logins when owners are configured", () => {
    assert.deepEqual(
      evaluateTailnetRequest(
        { "x-forwarded-for": "100.64.0.7", "tailscale-user-login": "guest@github" },
        owners,
      ),
      { allowed: false, reason: "not-owner" },
    );
  });

  it("refuses a repeated or malformed login", () => {
    for (const login of ["a@github, b@github", "a@github b@github", ["a@github", "b@github"]]) {
      assert.deepEqual(
        evaluateTailnetRequest(
          { "x-forwarded-for": "100.64.0.7", "tailscale-user-login": login },
          null,
        ),
        { allowed: false, reason: "anonymous-proxied" },
      );
    }
  });

  it("reads owner logins from the environment", () => {
    assert.equal(tailnetOwnerLoginsFromEnv({}), null);
    assert.equal(tailnetOwnerLoginsFromEnv({ JARVIS_TAILNET_OWNER_LOGINS: " , " }), null);
    assert.deepEqual(
      tailnetOwnerLoginsFromEnv({ JARVIS_TAILNET_OWNER_LOGINS: "Benny3840@github, other@github" }),
      new Set(["benny3840@github", "other@github"]),
    );
  });
});
