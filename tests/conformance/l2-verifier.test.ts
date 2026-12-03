// tests/conformance/l2-verifier.test.ts
// L2-VER catalog cases: one test per catalog case id, each asserting the runner handler's
// result class against the pinned fixture scenarios (§15.2 phases 1-11, §9.6/§9.7 rules).
// Test titles come from the coverage map so every title names its catalog case id.

import { describe, expect, it } from "vitest";
import { jcsCanonicalize } from "../../src/conformance/l2/jcs.js";
import { parseWireEnvelope, wireEnvelope } from "../../src/conformance/l2/wire.js";
import { createStatementLedger, verifyStatement } from "../../src/conformance/l2/verifier.js";
import { FIXED_T, FIXED_W, chainWires, reSignWire, trustAnchor, wire } from "../../src/conformance/l2/scenarios.js";
import { runL2Case } from "../../src/conformance/l2/runner.js";
import { L2_VER_TITLES } from "./l2-coverage.js";

describe("L2 verifier conformance (L2-VER)", () => {
  for (const { caseId, title } of L2_VER_TITLES) {
    it(`${caseId} — ${title}`, async () => {
      const outcome = await runL2Case(caseId, undefined);
      if (caseId === "L2-VER-045") {
        expect(outcome.result, `${caseId}: ${outcome.detail ?? ""}`).toBe("UNSUPPORTED-OPTIONAL");
      } else {
        expect(outcome.result, `${caseId}: ${outcome.detail ?? ""}`).toBe("PASS");
      }
    });
  }
});

function verify(wireText: string, recordWires: string[], T = FIXED_T) {
  const anchor = trustAnchor();
  return verifyStatement({ wire: wireText, recordWires, policyChannelProvenance: true,
    state: { anchor, T, W: FIXED_W, clockTrusted: true, mode: "statement-only" },
    ledger: createStatementLedger(anchor) });
}

it("L2-VER-012 uses the effective epoch immediately before and at a signed transfer", () => {
  const chain = ["Record0", "Record1", "Record2"].map(wire);
  expect(verify(wire("S5"), chain, 1769997599).verdict).toBe("VERIFIED");
  expect(verify(wire("S5"), chain, 1769997600)).toMatchObject({ verdict: "STALE", phase: 10 });
  const current = reSignWire("S7", payload => { payload.issuedAt = 1769997600; }, "key3");
  expect(verify(current, chain, 1769997600).verdict).toBe("VERIFIED");
});

it("L2-VER-009 evaluates compromised and revoked state before validity or identity", () => {
  const compromise = reSignWire("Record4R", payload => {
    const keys = payload.keys as { status: string }[];
    const revoked = keys.find(key => key.status === "revoked");
    if (revoked === undefined) throw new Error("fixture lacks the revoked key");
    revoked.status = "compromised";
  }, "key3");
  const prefix = chainWires("basePlus4A");
  expect(verify(wire("S7"), [...prefix, compromise])).toMatchObject({ verdict: "REVOKED", phase: 9 });
  const outside = reSignWire("S8", payload => {
    payload.issuedAt = 1770001201; payload.expiresAt = 1770001202; payload.entityId = "urn:relink:entity:other";
  }, "key3");
  expect(verify(outside, chainWires("basePlus4A4R"))).toMatchObject({ verdict: "REVOKED", phase: 9 });
});

it("L2-VER-005 dispatches unsupported algorithms before Ed25519 signature-length checks", () => {
  const pinned = parseWireEnvelope(wire("S7"));
  const other = wireEnvelope(jcsCanonicalize({ ...pinned.payload, algorithm: "other" }), "AA");
  const shortEd = wireEnvelope(pinned.payloadWireText, "AA");
  expect(verify(other, chainWires("base"))).toMatchObject({ verdict: "UNSUPPORTED_ALGORITHM", phase: 3 });
  expect(verify(shortEd, chainWires("base"))).toMatchObject({ verdict: "INVALID", phase: 8 });
});

it("L2-VER-046 treats only the payload bytes as signed and follows JCS Unicode rules", () => {
  const pinned = parseWireEnvelope(wire("S7"));
  const reordered = ' { "signature" : "' + pinned.signature + '", "extension" : {"measurement":-0.5}, "payload" : ' + pinned.payloadWireText + " } ";
  expect(verify(reordered, chainWires("base")).verdict).toBe("VERIFIED");
  const extended = reSignWire("S7", payload => {
    Object.defineProperty(payload, "__proto__", { value: "ordinary-name", enumerable: true });
    payload.measurement = -0.5;
  }, "key3");
  expect(parseWireEnvelope(extended).payload["__proto__"]).toBe("ordinary-name");
  expect(verify(extended, chainWires("base")).verdict).toBe("VERIFIED");
  expect(jcsCanonicalize({ text: "\u000b\u001f\u2028\u2029\u007f" })).toBe('{"text":"\\u000b\\u001f\u2028\u2029\u007f"}');
  expect(() => jcsCanonicalize("\ud800")).toThrow("unpaired Unicode surrogate");
  expect(() => parseWireEnvelope('{"payload":{"x":"\\ud800"},"signature":"AA"}')).toThrow("unpaired-unicode-surrogate");
  expect(() => parseWireEnvelope('{"payload":{"x":-0},"signature":"AA"}')).toThrow("payload-not-jcs-canonical");
});
