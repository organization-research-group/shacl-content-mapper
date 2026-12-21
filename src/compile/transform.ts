// Turtle source -> the result of a `transform` request (for the compiler),
// or the source of an ES module (for the runtime).

import { emitTypes } from "./emit.ts";
import type { Emitted } from "./fragment.ts";
import type { Range } from "../ir.ts";
import { SchemaError } from "./declarations.ts";
import { buildModel } from "./shacl.ts";
import type { PositionEncoding, TransformResult } from "../protocol.ts";
import { parseTurtle, type ParsedTurtle } from "./turtle.ts";

/** Whether a file is one that the mapper claims, by extension. Keep in sync with package.json. */
export const isShapesFile = (fileName: string) => fileName.endsWith(".shapes.ttl");

/** Shown as `shacl1`. */
const TURTLE_SYNTAX_ERROR = 1;
/** Shown as `shacl2`: the Turtle is well formed, and a declaration in it cannot be used. */
const SCHEMA_ERROR = 2;

export function transformShapes(
  content: string,
  encoding: PositionEncoding = "utf-16",
): TransformResult {
  return transform(content, encoding, (turtle) => emitTypes(buildModel(turtle)));
}

/** An ES module exporting one shape object per named shape. */
export function shapesModuleSource(content: string, runtimeSpecifier: string): string {
  const model = buildModel(parseOrThrow(content));
  return [
    `import { instantiate } from ${JSON.stringify(runtimeSpecifier)};`,
    `const shapes = instantiate(${embedded(model)});`,
    ...Object.keys(model.shapes).map(
      (name) => `export const ${name} = shapes[${JSON.stringify(name)}];`,
    ),
    "",
  ].join("\n");
}

function parseOrThrow(content: string): ParsedTurtle {
  const parsed = parseTurtle(content);
  if (!parsed.ok) throw new SyntaxError(parsed.error.message);
  return parsed.turtle;
}

/** A model as a JavaScript expression. Source ranges only serve span mappings, so they are left out. */
const embedded = (model: object) =>
  JSON.stringify(model, (key, value) => (key === "source" ? undefined : value));

/**
 * Parses, reports a file that cannot be used as a diagnostic, and converts
 * offsets to the host's encoding.
 */
function transform(
  content: string,
  encoding: PositionEncoding,
  emit: (turtle: ParsedTurtle) => Emitted,
): TransformResult {
  const original = offsets(content, encoding);
  const rejected = (messageText: string, range: Range, code: number): TransformResult => ({
    // Diagnostics stop the file from being checked, so its content does not matter.
    text: "export {};\n",
    extension: ".ts",
    diagnostics: [
      {
        messageText,
        start: original(range.start),
        length: original(range.end) - original(range.start),
        code,
      },
    ],
  });

  const parsed = parseTurtle(content);
  if (!parsed.ok) return rejected(parsed.error.message, parsed.error.range, TURTLE_SYNTAX_ERROR);

  let emitted: Emitted;
  try {
    emitted = emit(parsed.turtle);
  } catch (thrown) {
    if (!(thrown instanceof SchemaError)) throw thrown;
    return rejected(thrown.message, thrown.range ?? { start: 0, end: 0 }, SCHEMA_ERROR);
  }

  const { text, mappings } = emitted;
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
