import { randomUUID } from "node:crypto";

// An internal, unforgeable-by-JSON marker carrying the original numeric token.
export class OverflowJsonNumber {
  constructor(readonly source: string) {}
}

function visitJson(root: unknown, visit: (value: unknown) => void) {
  const stack = [root];
  while (stack.length) {
    const value = stack.pop();
    visit(value);
    if (value && typeof value === "object") {
      for (const child of Object.values(value)) stack.push(child);
    }
  }
}

// JSON.parse alone converts all overflowing literals to +/-Infinity and loses
// their distinct spellings. First validate normally, then replace only overflow
// number tokens outside strings with a collision-checked temporary marker.
export function parseDeviceJson(source: string): unknown {
  const parsed: unknown = JSON.parse(source);
  const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const overflows: { start: number; end: number; literal: string }[] = [];
  let pos = 0;
  while (pos < source.length) {
    if (source[pos] === '"') {
      pos++;
      while (pos < source.length) {
        if (source[pos] === "\\") {
          pos += 2;
          continue;
        }
        if (source[pos++] === '"') break;
      }
      continue;
    }
    if (source[pos] === "-" || (source[pos] >= "0" && source[pos] <= "9")) {
      number.lastIndex = pos;
      const match = number.exec(source);
      if (!match) throw new SyntaxError("Invalid JSON number");
      const literal = match[0];
      if (!Number.isFinite(Number(literal))) {
        overflows.push({ start: pos, end: pos + literal.length, literal });
      }
      pos += literal.length;
      continue;
    }
    pos++;
  }
  if (!overflows.length) return parsed;

  let marker: string;
  let collision: boolean;
  do {
    marker = `__hikvision_overflow_${randomUUID()}__`;
    collision = false;
    visitJson(parsed, (value) => {
      if (typeof value === "string" && value.startsWith(marker)) collision = true;
    });
  } while (collision);

  const chunks: string[] = [];
  let start = 0;
  for (const token of overflows) {
    chunks.push(source.slice(start, token.start), JSON.stringify(marker + token.literal));
    start = token.end;
  }
  chunks.push(source.slice(start));
  const replaced: unknown = JSON.parse(chunks.join(""));
  let converted = 0;
  const convert = (value: unknown): unknown => {
    if (typeof value !== "string" || !value.startsWith(marker)) return value;
    converted++;
    return new OverflowJsonNumber(value.slice(marker.length));
  };
  const result = convert(replaced);
  const stack: unknown[] = [result];
  while (stack.length) {
    const value = stack.pop();
    if (!value || typeof value !== "object" || value instanceof OverflowJsonNumber) continue;
    const object = value as Record<string, unknown>;
    for (const key of Object.keys(object)) {
      object[key] = convert(object[key]);
      stack.push(object[key]);
    }
  }
  // Duplicate JSON keys may have hidden an earlier marker during parsing.
  // Never accept that page as complete if any overflow source was lost.
  if (converted !== overflows.length)
    throw new SyntaxError("Overflow number hidden by duplicate JSON key");
  return result;
}
