// src/conformance/l2/wire.ts
// Strict wire parsing for L2 0.1 §7.1/§7.3 envelopes: `{ payload, signature }`.
// Duplicate members are detected in the raw wire text before any trust evaluation,
// and the payload member must already be the JCS serialization on the wire.

import { jcsCanonicalize } from "./jcs.js";
import { isBase64urlNoPadding } from "./base64url.js";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface JsonNode {
  raw: string;
  value: JsonValue;
  members?: ParsedMember[];
  items?: JsonNode[];
}

export class WireError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

interface ParsedMember {
  name: string;
  value: JsonNode;
}

class StrictParser {
  private readonly text: string;
  private pos = 0;

  constructor(text: string) {
    this.text = text;
  }

  static parse(text: string): JsonNode {
    const parser = new StrictParser(text);
    const node = parser.parseValue();
    parser.skipWhitespace();
    if (parser.pos !== text.length) {
      throw new WireError("trailing-content");
    }
    return node;
  }

  private skipWhitespace(): void {
    while (this.pos < this.text.length && /[ \t\r\n]/.test(this.text[this.pos] ?? "")) {
      this.pos += 1;
    }
  }

  private parseValue(): JsonNode {
    this.skipWhitespace();
    const start = this.pos;
    const char = this.text[this.pos];
    if (char === "{") {
      const members = this.parseObjectBody();
      return { raw: this.text.slice(start, this.pos), value: membersToObject(members), members };
    }
    if (char === "[") {
      const items = this.parseArrayBody();
      return { raw: this.text.slice(start, this.pos), value: items.map(item => item.value), items };
    }
    if (char === '"') {
      const value = this.parseStringLiteral();
      return { raw: this.text.slice(start, this.pos), value };
    }
    if (this.text.startsWith("true", this.pos)) {
      this.pos += 4;
      return { raw: "true", value: true };
    }
    if (this.text.startsWith("false", this.pos)) {
      this.pos += 5;
      return { raw: "false", value: false };
    }
    if (this.text.startsWith("null", this.pos)) {
      this.pos += 4;
      return { raw: "null", value: null };
    }
    const numberValue = this.parseNumberLiteral();
    return { raw: this.text.slice(start, this.pos), value: numberValue };
  }

  private parseStringLiteral(): string {
    // The opening quote is at this.pos.
    this.pos += 1;
    let out = "";
    while (this.pos < this.text.length) {
      const char = this.text[this.pos] ?? "";
      if (char === '"') {
        this.pos += 1;
        for (const scalar of out) {
          const unit = scalar.charCodeAt(0);
          if (scalar.length === 1 && unit >= 0xd800 && unit <= 0xdfff) {
            throw new WireError("unpaired-unicode-surrogate");
          }
        }
        return out;
      }
      if (char === "\\") {
        const next = this.text[this.pos + 1] ?? "";
        if (next === '"' || next === "\\" || next === "/") {
          out += next === "/" ? "/" : next;
          this.pos += 2;
        } else if (next === "b") {
          out += "\b";
          this.pos += 2;
        } else if (next === "t") {
          out += "\t";
          this.pos += 2;
        } else if (next === "n") {
          out += "\n";
          this.pos += 2;
        } else if (next === "r") {
          out += "\r";
          this.pos += 2;
        } else if (next === "f") {
          out += "\f";
          this.pos += 2;
        } else if (next === "u") {
          const hex = this.text.slice(this.pos + 2, this.pos + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new WireError("malformed-string-escape");
          }
          out += String.fromCharCode(Number.parseInt(hex, 16));
          this.pos += 6;
        } else {
          throw new WireError("malformed-string-escape");
        }
        continue;
      }
      const code = char.charCodeAt(0);
      if (code < 0x20) {
        throw new WireError("control-character-in-string");
      }
      out += char;
      this.pos += 1;
    }
    throw new WireError("unterminated-string");
  }

  private parseNumberLiteral(): number {
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(this.text.slice(this.pos));
    if (match === null || match[0] === "") {
      throw new WireError("malformed-number");
    }
    const value = Number(match[0]);
    if (!Number.isFinite(value)) {
      throw new WireError("non-finite-number");
    }
    this.pos += match[0].length;
    return value;
  }

  private parseObjectBody(): ParsedMember[] {
    this.pos += 1; // consume '{'
    const members: ParsedMember[] = [];
    const seen = new Set<string>();
    this.skipWhitespace();
    if (this.text[this.pos] === "}") {
      this.pos += 1;
      return members;
    }
    while (true) {
      this.skipWhitespace();
      if (this.text[this.pos] !== '"') {
        throw new WireError("object-member-name-must-be-string");
      }
      const name = this.parseStringLiteral();
      this.skipWhitespace();
      if (this.text[this.pos] !== ":") {
        throw new WireError("missing-colon-after-member-name");
      }
      this.pos += 1;
      const value = this.parseValue();
      if (seen.has(name)) {
        // Duplicate member detection happens on the raw wire text, before parsing.
        throw new WireError("duplicate-member");
      }
      seen.add(name);
      members.push({ name, value });
      this.skipWhitespace();
      const next = this.text[this.pos];
      if (next === ",") {
        this.pos += 1;
        continue;
      }
      if (next === "}") {
        this.pos += 1;
        return members;
      }
      throw new WireError("malformed-object");
    }
  }

  private parseArrayBody(): JsonNode[] {
    this.pos += 1; // consume '['
    const items: JsonNode[] = [];
    this.skipWhitespace();
    if (this.text[this.pos] === "]") {
      this.pos += 1;
      return items;
    }
    while (true) {
      items.push(this.parseValue());
      this.skipWhitespace();
      const next = this.text[this.pos];
      if (next === ",") {
        this.pos += 1;
        continue;
      }
      if (next === "]") {
        this.pos += 1;
        return items;
      }
      throw new WireError("malformed-array");
    }
  }
}

function membersToObject(members: ParsedMember[]): { [key: string]: JsonValue } {
  const out: { [key: string]: JsonValue } = Object.create(null);
  for (const member of members) {
    out[member.name] = member.value.value;
  }
  return out;
}

export interface WireEnvelope {
  /** Top-level member names, in wire order. */
  memberNames: string[];
  payload: { [key: string]: JsonValue };
  /** The payload member exactly as it appears on the wire; must equal its JCS serialization. */
  payloadWireText: string;
  signature: string;
  /** The full envelope text, outer whitespace trimmed. */
  trimmedWire: string;
}

/**
 * Parse a `{ payload, signature }` wire object. JSON whitespace both inside and outside the unsigned envelope is tolerated;
 * the payload member must already be the JCS serialization, and duplicate members
 * anywhere in the raw text fail the parse.
 */
export function parseWireEnvelope(wireText: string): WireEnvelope {
  const root = StrictParser.parse(wireText);
  const members = root.members;
  const payload = members?.find(member => member.name === "payload")?.value;
  if (payload?.members === undefined) throw new WireError("payload-not-object");
  if (jcsCanonicalize(payload.value) !== payload.raw) throw new WireError("payload-not-jcs-canonical");
  const signature = members?.find(member => member.name === "signature")?.value.value;
  if (typeof signature !== "string") throw new WireError("signature-not-string");
  if (!isBase64urlNoPadding(signature)) throw new WireError("signature-not-base64url");
  return {
    memberNames: members?.map(member => member.name) ?? [],
    payload: payload.value as { [key: string]: JsonValue },
    payloadWireText: payload.raw,
    signature,
    trimmedWire: root.raw
  };
}

/** Read the unsigned authority wrapper without rewriting any signed Record bytes. */
export function parseAuthorityRecordWires(wireText: string): string[] {
  const members = StrictParser.parse(wireText).members;
  const records = members?.[0];
  if (members?.length !== 1 || records?.name !== "records" || records.value.items === undefined) {
    throw new WireError("authority-records-array-required");
  }
  return records.value.items.map(item => {
    if (item.members === undefined) throw new WireError("authority-record-must-be-object");
    return item.raw;
  });
}

/** Build a canonical wire envelope from a canonical payload string and a signature. */
export function wireEnvelope(payloadCanonical: string, signature: string): string {
  return `{"payload":${payloadCanonical},"signature":${JSON.stringify(signature)}}`;
}
