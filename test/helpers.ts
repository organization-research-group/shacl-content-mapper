// `parse` preserves source offsets by taking a complete Turtle document.
// `model`, `shapes` and `data` prepend the shared prefixes to a snippet.

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Parser, Store } from "n3";
import type { Model, ObjectShape, ShapeName } from "../src/ir.ts";
import { buildModel } from "../src/compile/shacl.ts";
import { instantiate, type Shape } from "../src/runtime.ts";
import { parseTurtle, type ParsedTurtle } from "../src/compile/turtle.ts";

export const EX = "http://example.org/";

export const PREFIXES = `@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <${EX}> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
`;

/** The repository root, with a trailing slash. */
export const repo = fileURLToPath(new URL("../", import.meta.url));
export const tsc = `${repo}node_modules/.bin/tsc`;

/** Parses a complete Turtle document, which must be well formed. */
export function parse(source: string): ParsedTurtle {
  const result = parseTurtle(source);
  assert.ok(result.ok, result.ok ? undefined : result.error.message);
  return result.turtle;
}

/** Compile a shapes snippet. */
export const model = (body: string): Model => buildModel(parse(PREFIXES + body));

/** Look up a named shape and assert that it defines an object. */
export function objectShape(shapes: Model["shapes"], name: string): ObjectShape {
  const shape = shapes[name as ShapeName];
  assert.ok(shape?.kind === "object", `${name} is not a shape with properties`);
  return shape;
}

/** Compile and instantiate a shapes snippet. */
export const shapes = (body: string): Record<string, Shape<unknown>> => instantiate(model(body));

/** Parse a data snippet into an N3 store. */
export const data = (body: string): Store => new Store(new Parser().parse(PREFIXES + body));
