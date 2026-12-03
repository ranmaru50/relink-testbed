// tests/conformance/l2-server.test.ts
// L2-SRV catalog cases against the offline node:http stub Resolver: an explicit fixture
// registry, ephemeral port, clean close, and the §6 HTTP contract. The same handlers run
// against a Native/Container profile base URL through run.ts wiring.
// Test titles come from the coverage map so every title names its catalog case id.

import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { FetchHttpClient } from "../../src/conformance/httpClient.js";
import { runL2Case, defaultStubEntries } from "../../src/conformance/l2/runner.js";
import { ANCHOR_ID, chainWires, FIXED_T, duplicateFirstPayloadMemberWire as duplicateMember, wire } from "../../src/conformance/l2/scenarios.js";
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
    return await runL2Case(caseId, { client: new FetchHttpClient({ strictUtf8: true }), baseUrl: stub.baseUrl, requestLog: stub.log });
  } finally {
    await stub.close();
  }
}

describe("L2 server conformance (L2-SRV)", () => {
  for (const { caseId, title } of L2_SRV_TITLES) {
    it(`${caseId} — ${title}`, async () => {
      const outcome = await runWithStub(caseId);
      expect(outcome.result, `${caseId}: ${outcome.detail ?? ""}`).toBe(["L2-SRV-003", "L2-SRV-007", "L2-SRV-008"].includes(caseId) ? "NOT-EVALUATED" : "PASS");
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
        expect((await runL2Case(id, { client: native, baseUrl: stub.baseUrl })).result).toBe(id === "L2-SRV-002" ? "PASS" : "NOT-EVALUATED");
      }

      const sha = "26b05a9162f72f99c585b4e67050098d4ba3bf5e";
      await expect(runL2Suite({ profile: "native", baseUrl: stub.baseUrl })).rejects.toThrow("RELINK_RESOLVER_COMMIT");
      const live = { profile: "native", baseUrl: stub.baseUrl, resolverCommit: sha };
      await expect(runL2Suite(live)).rejects.toThrow("RELINK_L2_FIXTURE_MODE");
      await expect(runL2Suite({ ...live, fixtureMode: "pinned-t" })).rejects.toThrow("RELINK_L2_CACHE_BOUND");
      await expect(runL2Suite({ ...live, baseUrl: "https://example.test", fixtureMode: "pinned-t", cacheBound: 600 })).rejects.toThrow("loopback");
      const report = await runL2Suite({ ...live, fixtureMode: "pinned-t", cacheBound: 2800 });
      expect(report.resolverCommit).toBe(sha);
      const serverRows = report.results.filter(row => row.target === "L2-SERVER");
      expect(serverRows).toHaveLength(8);
      expect(serverRows.filter(row => row.result === "NOT-EVALUATED").map(row => row.caseId))
        .toEqual(["L2-SRV-001", "L2-SRV-003", "L2-SRV-004", "L2-SRV-007", "L2-SRV-008"]);
      expect(serverRows.filter(row => row.result === "FAIL")).toHaveLength(0);
      expect(serverRows.every(row => row.profile === "native" && row.resolverCommit === sha)).toBe(true);
      const localRows = report.results.filter(row => row.target !== "L2-SERVER");
      expect(localRows).toHaveLength(83);
      expect(localRows.every(row => row.profile === "testbed-in-process" && row.resolverCommit === "not-applicable")).toBe(true);
    } finally {
      await stub.close();
    }
  });

  it.each([
    ["duplicated payload field", duplicateMember("Record0"), "FAIL"],
    ["whitespace in signed payload", wire("Record0").replace('"payload":{', '"payload":{ '), "FAIL"],
    ["alternate numeric representation", wire("Record0").replace('"recordGeneration":0', '"recordGeneration":0.0'), "FAIL"],
    ["string instead of Record object", JSON.stringify(wire("Record0")), "FAIL"],
    ["whitespace outside signed payload", wire("Record0").replace('{"payload":', '{ "payload" : '), "PASS"]
  ])("L2-SRV-002 observes %s in the original HTTP body", async (_label, first, result) => {
    const { createServer } = await import("node:http");
    const activePath = "/relink/" + ANCHOR_ID + "/authority";
    const stub = await startStubResolverServer({ entries: defaultStubEntries(), fixedT: FIXED_T });
    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{ "records" : [ ' + [first, ...chainWires("chain0to4").slice(1)].join(", ") + " ] }");
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("no HTTP listen port");
      const baseUrl = "http://127.0.0.1:" + String(address.port);
      const client = new FetchHttpClient({ strictUtf8: true });
      const outcome = await runL2Case("L2-SRV-002", {
        baseUrl, client: { request: req => client.request(req.url.endsWith(activePath) ? req : { ...req, url: req.url.replace(baseUrl, stub.baseUrl) }) }
      });
      expect(outcome.result, outcome.detail).toBe(result);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await stub.close();
    }
  });

  it("L2-SRV-001 still fails observed checks when other evidence is missing", async () => {
    const stub = await startStubResolverServer({ entries: defaultStubEntries(), fixedT: FIXED_T });
    const client = new FetchHttpClient();
    try {
      const result = await runL2Case("L2-SRV-001", { baseUrl: stub.baseUrl, client: { request: async req => {
        const response = await client.request(req);
        return req.url.endsWith("?l=2") && response.status === 200
          ? { ...response, headers: { ...response.headers, "content-type": "text/plain" } }
          : response;
      } } });
      expect(result.result).toBe("FAIL");
      expect(result.observation.notEvaluated).toContain("method rejected before registration lookup");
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
