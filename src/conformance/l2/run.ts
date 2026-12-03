// src/conformance/l2/run.ts
// L2 conformance entrypoint: runs every L2 catalog case against a profile base URL (Native or
// Container when wired through the environment) or against the offline stub, and writes a
// ConformanceReport JSON artifact with the L2-* targets and catalog version 0.1-draft.

import { pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { FetchHttpClient } from "../httpClient.js";
import { L2_CONFORMANCE_CATALOG_VERSION, L2_CONFORMANCE_CASES } from "./catalog.js";
import { buildConformanceResult, type ReportContext } from "./result.js";
import { runL2Case, defaultStubEntries, type L2RunContext } from "./runner.js";
import { startStubResolverServer } from "./stubResolverServer.js";
import { FIXED_T } from "./scenarios.js";
import type { ConformanceReport, ConformanceResult } from "../types.js";

/** Run all L2 catalog cases; the offline stub is used when no base URL is wired. */
export async function runL2Suite(options: {
  profile: string;
  baseUrl?: string | undefined;
  resolverCommit?: string;
  fixtureMode?: string;
  cacheBound?: number;
}): Promise<ConformanceReport> {
  const resolverCommit = options.resolverCommit ?? "not-applicable";
  if (options.baseUrl !== undefined && !/^[0-9a-f]{40}$/i.test(resolverCommit)) {
    throw new Error("RELINK_RESOLVER_COMMIT must state the full tested Resolver SHA for live runs");
  }
  if (options.baseUrl !== undefined && options.fixtureMode !== "pinned-t") {
    throw new Error("Live L2 runs require RELINK_L2_FIXTURE_MODE=pinned-t and an isolated, seeded Resolver");
  }
  if (options.baseUrl !== undefined) {
    const url = new URL(options.baseUrl);
    if (!["127.0.0.1", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol)
      || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
      throw new Error("The pinned L2 fixture profile requires a loopback URL; forward an isolated remote fixture port if needed");
    }
  }
  const cacheBound = options.cacheBound;
  if (options.baseUrl !== undefined && (cacheBound === undefined || !Number.isSafeInteger(cacheBound) || cacheBound < 0)) {
    throw new Error("RELINK_L2_CACHE_BOUND must state the configured deployment cache bound in seconds");
  }
  const stub = options.baseUrl === undefined ? await startStubResolverServer({ entries: defaultStubEntries(), fixedT: FIXED_T }) : undefined;
  const context: L2RunContext = {
    client: new FetchHttpClient({ strictUtf8: true }),
    baseUrl: options.baseUrl ?? stub?.baseUrl ?? "",
    ...(cacheBound === undefined || stub !== undefined ? {} : { fixtureCacheBound: cacheBound }),
    ...(stub === undefined ? {} : { requestLog: stub.log })
  };
  const reportContext: ReportContext = {
    catalogVersion: L2_CONFORMANCE_CATALOG_VERSION,
    profile: options.profile,
    resolverCommit: options.baseUrl === undefined ? "not-applicable" : resolverCommit
  };
  const results: ConformanceResult[] = [];
  try {
    for (const caseItem of L2_CONFORMANCE_CASES) {
      const target = caseItem.targets[0];
      if (target === undefined) {
        throw new Error(`catalog case ${caseItem.id} has no target`);
      }
      const fromServer = target === "L2-SERVER";
      const caseContext = fromServer
        ? reportContext
        : { ...reportContext, profile: "testbed-in-process", resolverCommit: "not-applicable" };
      try {
        const outcome = await runL2Case(caseItem.id, fromServer ? context : undefined);
        if (fromServer) {
          outcome.observation.fixture = { mode: "pinned-t", evaluationTime: FIXED_T, cacheBound: cacheBound ?? null };
        }
        results.push(buildConformanceResult(caseItem, target, caseContext, outcome));
      } catch (error) {
        results.push(buildConformanceResult(caseItem, target, caseContext, {
          result: "FAIL",
          observation: {},
          detail: error instanceof Error ? error.message : "Unexpected case execution error"
        }));
      }
    }
  } finally {
    if (stub !== undefined) {
      await stub.close();
    }
  }
  return {
    catalogVersion: L2_CONFORMANCE_CATALOG_VERSION,
    profile: options.profile,
    resolverCommit: reportContext.resolverCommit,
    generatedAt: new Date().toISOString(),
    results
  };
}

/** CLI: writes the L2 report artifact for the profile wired in the environment. */
async function main(): Promise<void> {
  const nativeUrl = process.env.RELINK_NATIVE_URL;
  const containerUrl = process.env.RELINK_CONTAINER_URL;
  if (nativeUrl !== undefined && containerUrl !== undefined) {
    throw new Error("Set only one live profile URL per L2 run");
  }
  const profile = nativeUrl !== undefined ? "native" : containerUrl !== undefined ? "container" : "stub-offline";
  const baseUrl = nativeUrl ?? containerUrl;
  const resolverCommit = process.env.RELINK_RESOLVER_COMMIT;
  const fixtureMode = process.env.RELINK_L2_FIXTURE_MODE;
  const boundInput = process.env.RELINK_L2_CACHE_BOUND;
  const cacheBound = boundInput !== undefined && /^[0-9]+$/.test(boundInput) ? Number(boundInput) : undefined;
  const report = await runL2Suite({
    profile, baseUrl,
    ...(resolverCommit === undefined ? {} : { resolverCommit }),
    ...(fixtureMode === undefined ? {} : { fixtureMode }),
    ...(cacheBound === undefined ? {} : { cacheBound })
  });
  const outputDirectory = process.env.RELINK_L2_OUTPUT_DIR ?? "reports/resolver-l2-0.1-draft";
  await mkdir(outputDirectory, { recursive: true });
  const path = `${outputDirectory}/${profile}.json`;
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  for (const target of new Set(report.results.map(result => result.target))) {
    const cases = report.results.filter(result => result.target === target);
    const failed = cases.filter(result => result.result === "FAIL").length;
    const pending = cases.filter(result => result.result === "NOT-EVALUATED").length;
    console.log(`${target} (${cases[0]?.profile}): ${String(cases.length)} cases, ${String(failed)} FAIL, ${String(pending)} NOT-EVALUATED`);
  }
  console.log(path);
  if (report.results.some(result => result.result === "FAIL")) {
    process.exitCode = 1;
  } else if (baseUrl !== undefined && report.results.some(result => result.result === "NOT-EVALUATED")) {
    process.exitCode = 2;
  }
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
