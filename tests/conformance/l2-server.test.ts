// tests/conformance/l2-server.test.ts
// L2-SRV catalog cases against the offline node:http stub Resolver: an explicit fixture
// registry, ephemeral port, clean close, and the §6 HTTP contract. The same handlers run
// against a Native/Container profile base URL through run.ts wiring.
// Test titles come from the coverage map so every title names its catalog case id.

import { describe, expect, it } from "vitest";
import { FetchHttpClient } from "../../src/conformance/httpClient.js";
import { runL2Case, defaultStubEntries } from "../../src/conformance/l2/runner.js";
import { FIXED_T } from "../../src/conformance/l2/scenarios.js";
import { startStubResolverServer } from "../../src/conformance/l2/stubResolverServer.js";
import { runL2Suite } from "../../src/conformance/l2/run.js";
import type { CaseOutcome } from "../../src/conformance/l2/result.js";
import { L2_EXTRA_TITLES, L2_SRV_TITLES } from "./l2-coverage.js";

/** Start the stub, run one handler against it, and always close the server cleanly. */
async function runWithStub(caseId: string, options: { includeReferrerPolicy?: boolean } = {}): Promise<CaseOutcome> {
  const stub = await startStubResolverServer({
    entries: defaultStubEntries(),
    fixedT: FIXED_T,
    includeReferrerPolicy: options.includeReferrerPolicy ?? true
  });
  try {
    return await runL2Case(caseId, { client: new FetchHttpClient(), baseUrl: stub.baseUrl });
  } finally {
    await stub.close();
  }
}

describe("L2 server conformance (L2-SRV)", () => {
  for (const { caseId, title } of L2_SRV_TITLES) {
    it(`${caseId} — ${title}`, async () => {
      const outcome = await runWithStub(caseId);
      expect(outcome.result, `${caseId}: ${outcome.detail ?? ""}`).toBe("PASS");
    });
  }

  it("L2-SRV-002 / L2-SRV-004 — native 500 and 501 are fail-closed and correctly attributed", async () => {
    const stub = await startStubResolverServer({ entries: defaultStubEntries(), fixedT: FIXED_T });
    try {
      const client = new FetchHttpClient();
      const native = {
        request: async (request: Parameters<FetchHttpClient["request"]>[0]) => {
          const response = await client.request(request);
          const level = new URL(request.url).searchParams.get("l");
          return level === "1" || level === "3" ? { ...response, status: 501 } : response;
        }
      };
      for (const id of ["L2-SRV-002", "L2-SRV-004", "L2-SRV-007"]) {
        expect((await runL2Case(id, { client: native, baseUrl: stub.baseUrl })).result).toBe("PASS");
      }

      const sha = "26b05a9162f72f99c585b4e67050098d4ba3bf5e";
      await expect(runL2Suite({ profile: "native", baseUrl: stub.baseUrl })).rejects.toThrow("RELINK_RESOLVER_COMMIT");
      const report = await runL2Suite({ profile: "native", baseUrl: stub.baseUrl, resolverCommit: sha });
      expect(report.resolverCommit).toBe(sha);
      const serverRows = report.results.filter(row => row.target === "L2-SERVER");
      expect(serverRows).toHaveLength(8);
      expect(serverRows.every(row => row.profile === "native" && row.resolverCommit === sha)).toBe(true);
      const localRows = report.results.filter(row => row.target !== "L2-SERVER");
      expect(localRows).toHaveLength(83);
      expect(localRows.every(row => row.profile === "testbed-in-process" && row.resolverCommit === "not-applicable")).toBe(true);
    } finally {
      await stub.close();
    }
  });

  it(L2_EXTRA_TITLES[8]?.[1] ?? "L2-SRV-006 deviation", async () => {
    const outcome = await runWithStub("L2-SRV-006", { includeReferrerPolicy: false });
    expect(outcome.result).toBe("PASS-WITH-DEVIATION");
    expect(String(outcome.detail)).toContain("deviation");
  });
});
