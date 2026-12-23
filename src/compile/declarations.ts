// Read active property shapes, counts, classes, paths and names from the
// Turtle graph. `shacl.ts` uses these declarations to infer types.

import type { Term } from "@rdfjs/types";
import { booleanOf, numberOf } from "../ir.ts";
import type { Bounds, Range } from "../ir.ts";
import { RDF, RDFS, SH } from "../namespaces.ts";
import type { Reader } from "./graph.ts";
import { camelCase, localName } from "./names.ts";
import type { NameCandidate } from "./names.ts";
import { position } from "./turtle.ts";
import type { ParsedTurtle } from "./turtle.ts";

/**
 * Invalid declaration in the shapes file. The compiler reports a diagnostic
 * and the Node loader throws this error during import.
 */
export class SchemaError extends Error {
  override name = "SchemaError";
  /** Source range of the invalid declaration, when available. */
  readonly range: Range | undefined;

  constructor(message: string, range: Range | undefined) {
    super(message);
    this.range = range;
  }
}

/** Property shape with a parsed path and a proposed field name. */
export interface Candidate extends NameCandidate {
  propertyShape: Term;
  source: Range | undefined;
}

/** Read declarations and their source locations from one shapes file. */
export function declarations({ content, nodeRange, objectRange }: ParsedTurtle, graph: Reader) {
  const { objects, object, has, subjects, predicates, path } = graph;

  /** Active property shapes, including nested properties. */
  const properties = (node: Term) =>
    objects(node, SH + "property").filter((each) => {
      const deactivated = object(each, SH + "deactivated");
      return !deactivated || booleanOf(deactivated.value) !== true;
    });
  const counts = (node: Term): Bounds => ({
    min: count(node, "minCount") ?? 0,
    max: count(node, "maxCount") ?? null,
  });
  /**
   * A count must have one distinct value. Picking the first would make the
   * result depend on store order. Reject invalid numbers before embedding
   * the model because JSON converts `NaN` and infinities to `null`.
   */
  function count(node: Term, local: "minCount" | "maxCount"): number | undefined {
    const [value, ...others] = objects(node, SH + local)
      .map((value) => ({ value, range: objectRange(node, SH + local, value) }))
      .sort((a, b) => position(a.range) - position(b.range));
    if (!value) return undefined;
    const [second] = others;
    // Fall back to the property shape when the value has no source token.
    const at = (found: typeof value) => found.range ?? nodeRange(node);
    if (second)
      throw refused(`sh:${local} has ${others.length + 1} values, and can have one`, at(second));
    const { value: term, range } = value;
    const number = term.termType === "Literal" ? numberOf(term.value, "integer") : undefined;
    if (number !== undefined && number >= 0 && Number.isSafeInteger(number)) return number;
    const kind = unwritten(term);
    const written = range ? content.slice(range.start, range.end) : term.value;
    throw refused(
      kind
        ? `sh:${local} is ${kind}, not a non-negative integer`
        : `sh:${local} ${written} is not a non-negative integer`,
      at(value),
    );
  }
  /** Describe lists and blank nodes without exposing parser-generated IDs. */
  function unwritten(term: Term): string | undefined {
    if (term.termType === "BlankNode") return has(term, RDF + "first") ? "a list" : "a blank node";
    if (term.termType === "NamedNode" && term.value === RDF + "nil") return "an empty list";
  }
  function refused(message: string, range: Range | undefined): SchemaError {
    // Include a line number for the Node loader, which displays only the message.
    const line = range ? ` (line ${content.slice(0, range.start).split(/\r\n|\r|\n/).length})` : "";
    return new SchemaError(message + line, range);
  }
  /** Class IRIs from `sh:class`, in source order. */
  const classes = (node: Term): string[] =>
    objects(node, SH + "class")
      .filter((cls) => cls.termType === "NamedNode")
      .sort(
        (a, b) =>
          position(objectRange(node, SH + "class", a)) -
          position(objectRange(node, SH + "class", b)),
      )
      .map((cls) => cls.value);
  /** Exclude deactivated properties when counting unused constraints. */
  const values = (node: Term, predicate: string) =>
    predicate === SH + "property" ? properties(node) : objects(node, predicate);

  const isNodeShape = (node: Term) =>
    has(node, RDF + "type", SH + "NodeShape") ||
    has(node, SH + "property") ||
    has(node, SH + "targetClass");

  /** Include the shape itself as an implicit target class if it is also an `rdfs:Class`. */
  const targetClasses = (node: Term): string[] => {
    // Ignore literals even if their text matches a class IRI.
    const stated = objects(node, SH + "targetClass")
      .filter((cls) => cls.termType === "NamedNode")
      .map((cls) => cls.value);
    const implicit =
      node.termType === "NamedNode" && isNodeShape(node) && has(node, RDF + "type", RDFS + "Class");
    return [...new Set(implicit ? [...stated, node.value] : stated)];
  };
  // Index explicit and implicit targets once for `sh:class` lookups.
  const targeting = new Map<string, Term[]>();
  for (const subject of [
    ...subjects(SH + "targetClass"),
    ...subjects(RDF + "type", RDFS + "Class"),
  ])
    for (const cls of targetClasses(subject)) {
      const shapes = targeting.get(cls) ?? [];
      if (!shapes.some((shape) => shape.equals(subject))) targeting.set(cls, [...shapes, subject]);
    }
  const shapesTargeting = (cls: string): readonly Term[] => targeting.get(cls) ?? [];

  /** A named shape is unresolved if it never appears as a subject in this file. */
  const isUndescribed = (node: Term) =>
    node.termType === "NamedNode" && predicates(node).length === 0;

  /** Preserve the Turtle prefix for disambiguation, or use the full IRI for `<…>`. */
  function written(range: Range | undefined, iri: string): string {
    const token = range && content.slice(range.start, range.end);
    return token && !token.startsWith("<") ? token : iri;
  }

  /**
   * Propose a field name and fallbacks for collision resolution. A missing
   * path or name produces a comment in the generated interface.
   */
  function candidate(propertyShape: Term): Candidate | { skipped: string } {
    const pathNode = object(propertyShape, SH + "path");
    const parsed = pathNode && path(pathNode);
    const given = object(propertyShape, SH + "name");
    // Only a single predicate has a local name. Complex paths need `sh:name`.
    const name = given?.value ?? (parsed?.kind === "predicate" ? localName(parsed.iri) : undefined);
    if (pathNode && parsed && name !== undefined) {
      const source =
        parsed.kind === "predicate"
          ? objectRange(propertyShape, SH + "path", pathNode)
          : given && objectRange(propertyShape, SH + "name", given);
      // Try the local name before falling back to the spelling in the source.
      const fallbacks =
        parsed.kind === "predicate"
          ? [camelCase(localName(parsed.iri)), written(source, parsed.iri)]
          : [];
      return { propertyShape, path: parsed, name: camelCase(name), fallbacks, source };
    }
    const label =
      propertyShape.termType === "NamedNode"
        ? localName(propertyShape.value)
        : "anonymous property shape";
    const reason = parsed
      ? "a path that is not a single predicate needs sh:name"
      : "no usable sh:path";
    return { skipped: `${label}: ${reason}` };
  }

  return {
    properties,
    counts,
    classes,
    values,
    isNodeShape,
    targetClasses,
    shapesTargeting,
    isUndescribed,
    candidate,
    refused,
  };
}
