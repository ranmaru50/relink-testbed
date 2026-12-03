// tests/conformance/l2-server.test.ts
// L2-SRV catalog cases against the offline node:http stub Resolver: an explicit fixture
// registry, ephemeral port, clean close, and the §6 HTTP contract. The same handlers run
// against a Native/Container profile base URL through run.ts wiring.
// Test titles come from the coverage map so every title names its catalog case id.

import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { FetchHttpClient } from "../../src/conformance/httpClient.js";
import { runL2Case, defaultStubEntries, SRV_GAP_UUID, SRV_RETIRED_UUID, SRV_SUSPENDED_UUID } from "../../src/conformance/l2/runner.js";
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

/** Serve one controlled fixture response over loopback, and use the clean stub for the rest. */
async function runWithResponse(caseId: string, path: string, status: number, body: string): Promise<CaseOutcome> {
  const { createServer } = await import("node:http");
  const stub = await startStubResolverServer({ entries: defaultStubEntries(), fixedT: FIXED_T });
  const server = createServer((_req, res) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body);
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no HTTP listen port");
    const baseUrl = "http://127.0.0.1:" + String(address.port);
    const client = new FetchHttpClient({ strictUtf8: true });
    return await runL2Case(caseId, {
      baseUrl,
      client: { request: req => client.request(req.url === baseUrl + path ? req : { ...req, url: req.url.replace(baseUrl, stub.baseUrl) }) }
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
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
    const path = "/relink/" + ANCHOR_ID + "/authority";
    const body = '{ "records" : [ ' + [first, ...chainWires("chain0to4").slice(1)].join(", ") + " ] }";
    const outcome = await runWithResponse("L2-SRV-002", path, 200, body);
    expect(outcome.result, outcome.detail).toBe(result);
  });

  it("L2-SRV-001 rejects a 410 diagnostic that includes a statement", async () => {
    const path = "/relink/" + SRV_RETIRED_UUID + "?l=2";
    const outcome = await runWithResponse("L2-SRV-001", path, 410, '{"error":"gone","statement":' + wire("S7") + "}");
    expect(outcome.result).toBe("FAIL");
    expect(outcome.observation.checks).toMatchObject({ "retired-410": true, "no-suspended-retired-served": false });
  });

  it.each([[SRV_SUSPENDED_UUID, 404], [SRV_RETIRED_UUID, 410]] as const)(
    "L2-SRV-002 rejects returned authority Records for non-active Anchor %s (HTTP %i)", async (uuid, status) => {
      const path = "/relink/" + uuid + "/authority";
      const body = '{"records":[' + chainWires("chain0to4").join(",") + "]}";
      const outcome = await runWithResponse("L2-SRV-002", path, status, body);
      expect(outcome.result).toBe("FAIL");
      expect(outcome.observation.checks).toMatchObject({ "no-suspended-retired-authority-material": false });
    }
  );

  it("L2-SRV-002 permits a diagnostic without authority material", async () => {
    const path = "/relink/" + SRV_RETIRED_UUID + "/authority";
    const outcome = await runWithResponse("L2-SRV-002", path, 410, '{"error":"gone","records":[]}');
    expect(outcome.result, outcome.detail).toBe("PASS");
  });

  it("L2-SRV-002 does not treat a generic 503 as evidence of gap detection", async () => {
    const path = "/relink/" + SRV_GAP_UUID + "/authority";
    const outcome = await runWithResponse("L2-SRV-002", path, 503, '{"error":"unavailable"}');
    expect(outcome.result).toBe("FAIL");
    expect(outcome.observation.checks).toMatchObject({ "pinned-gap-500-without-authority-material": false });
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
