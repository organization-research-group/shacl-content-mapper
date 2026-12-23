// Shared entry points for the TypeScript mapper and the Node loader.

import { emitTypes } from "./emit.ts";
import type { Emitted } from "./fragment.ts";
import type { Range } from "../ir.ts";
import { SchemaError } from "./declarations.ts";
import { buildModel } from "./shacl.ts";
import type { PositionEncoding, TransformResult } from "../protocol.ts";
import { parseTurtle } from "./turtle.ts";

/** Keep this extension in sync with `typescript.contentMapper.extensions` in package.json. */
export const isShapesFile = (fileName: string) => fileName.endsWith(".shapes.ttl");

/** `shacl1` reports a Turtle syntax error. */
const TURTLE_SYNTAX_ERROR = 1;
/** `shacl2` reports an invalid declaration in syntactically valid Turtle. */
const SCHEMA_ERROR = 2;

/** An ES module exporting one shape object per named shape. */
export function shapesModuleSource(content: string, runtimeSpecifier: string): string {
  const parsed = parseTurtle(content);
  if (!parsed.ok) throw new SyntaxError(parsed.error.message);
  const model = buildModel(parsed.turtle);
  return [
    `import { instantiate } from ${JSON.stringify(runtimeSpecifier)};`,
    `const shapes = instantiate(${embedded(model)});`,
    ...Object.keys(model.shapes).map(
      (name) => `export const ${name} = shapes[${JSON.stringify(name)}];`,
    ),
    "",
  ].join("\n");
}

/** Omit source ranges from the runtime model. Only the type checker needs them. */
const embedded = (model: object) =>
  JSON.stringify(model, (key, value) => (key === "source" ? undefined : value));

/**
 * Generate TypeScript or report a source diagnostic. Express all offsets
 * in the position encoding negotiated with the host.
 */
export function transformShapes(
  content: string,
  encoding: PositionEncoding = "utf-16",
): TransformResult {
  const original = offsets(content, encoding);
  const rejected = (messageText: string, range: Range, code: number): TransformResult => ({
    // The host skips type checking when the mapper reports a diagnostic.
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
    emitted = emitTypes(buildModel(parsed.turtle));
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
