// Turtle source -> the result of a `transform` request.

import { emitTypes, type Emitted } from "./emit.ts";
import { buildModel } from "./model.ts";
import type { PositionEncoding, TransformResult } from "./protocol.ts";
import { parseTurtle, type ParsedTurtle } from "./turtle.ts";

/** Shown as `shacl1`. */
const TURTLE_SYNTAX_ERROR = 1;

export function transformShapes(
  content: string,
  encoding: PositionEncoding = "utf-16",
): TransformResult {
  return transform(content, encoding, (turtle) => emitTypes(buildModel(turtle)));
}

/** Parses, reports a syntax error as a diagnostic, and converts offsets to the host's encoding. */
function transform(
  content: string,
  encoding: PositionEncoding,
  emit: (turtle: ParsedTurtle) => Emitted,
): TransformResult {
  const original = offsets(content, encoding);
  const parsed = parseTurtle(content);
  if (!parsed.ok) {
    const { message, range } = parsed.error;
    const start = original(range.start);
    return {
      // Diagnostics stop the file from being checked, so its content does not matter.
      text: "export {};\n",
      extension: ".ts",
      diagnostics: [
        {
          messageText: message,
          start,
          length: original(range.end) - start,
          code: TURTLE_SYNTAX_ERROR,
        },
      ],
    };
  }

  const { text, mappings } = emit(parsed.turtle);
  const virtual = offsets(text, encoding);
  return {
    text,
    extension: ".ts",
    mappings: mappings.map(([vStart, vLength, oStart, oLength, kind, features]) => [
      virtual(vStart),
      virtual(vStart + vLength) - virtual(vStart),
      original(oStart),
      original(oStart + oLength) - original(oStart),
      kind,
      features,
    ]),
  };
}

/** Converts a UTF-16 offset into `text` to the given encoding. */
function offsets(text: string, encoding: PositionEncoding): (utf16Offset: number) => number {
  if (encoding === "utf-16") return (offset) => offset;
  const encoder = new TextEncoder();
  return (offset) => encoder.encode(text.slice(0, offset)).length;
}
