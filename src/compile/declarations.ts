// What a SHACL shapes graph declares, read as it is written: the property
// shapes of a node that are in force, the counts of a property shape, the
// classes a shape targets, and what a property shape says of its path and
// name. Nothing here decides what a declaration means for a type. shacl.ts
// does that, and asks these questions of the graph on the way.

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
 * A declaration in the shapes file that cannot be used. It is a fault of the
 * file, found while the model is built, so no data is involved: a node that
 * does not fit its shape raises the runtime's `ShapeError`, never this.
 */
export class SchemaError extends Error {
  override name = "SchemaError";
  /** Where the declaration is written, if that is known. */
  readonly range: Range | undefined;

  constructor(message: string, range: Range | undefined) {
    super(message);
    this.range = range;
  }
}

/** A property shape that has a path and a name to go by, and where that name is written. */
export interface Candidate extends NameCandidate {
  propertyShape: Term;
  source: Range | undefined;
}

/** Questions of one shapes graph, which is read through `graph`. */
export function declarations({ content, nodeRange, objectRange }: ParsedTurtle, graph: Reader) {
  const { objects, object, has, subjects, predicates, path } = graph;

  /** The property shapes of a node shape, or nested in a property shape, that are in force. */
  const properties = (node: Term) =>
    objects(node, SH + "property").filter((each) => {
      const deactivated = object(each, SH + "deactivated");
      return !deactivated || booleanOf(deactivated.value) !== true;
    });
  /** How many values a property shape allows. */
  const counts = (node: Term): Bounds => ({
    min: count(node, "minCount") ?? 0,
    max: count(node, "maxCount") ?? null,
  });
  /**
   * A count that a property shape states. It has to be a non-negative
   * integer, and one that is not is refused here: read as a number it would
   * be `NaN`, which bounds nothing and is `null` in the embedded model. So is
   * a count with two values, since which of them bounds the property would
   * depend on the order they come out of the store.
   */
  function count(node: Term, local: "minCount" | "maxCount"): number | undefined {
    const [value, ...others] = objects(node, SH + local)
      .map((value) => ({ value, range: objectRange(node, SH + local, value) }))
      .sort((a, b) => position(a.range) - position(b.range));
    if (!value) return undefined;
    const [second] = others;
    // A value that is not located itself is reported at the property shape.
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
  /** What a term is, if it is not written as one token. The label of a blank node is the parser's and not in the file. */
  function unwritten(term: Term): string | undefined {
    if (term.termType === "BlankNode") return has(term, RDF + "first") ? "a list" : "a blank node";
    if (term.termType === "NamedNode" && term.value === RDF + "nil") return "an empty list";
  }
  /** What is wrong with the shapes at `range`. */
  function refused(message: string, range: Range | undefined): SchemaError {
    // Syntax errors say which line as well, and the loader has nothing else to go by.
    const line = range ? ` (line ${content.slice(0, range.start).split(/\r\n|\r|\n/).length})` : "";
    return new SchemaError(message + line, range);
  }
  /** The classes that `sh:class` names, in the order they are written. */
  const classes = (node: Term): string[] =>
    objects(node, SH + "class")
      .filter((cls) => cls.termType === "NamedNode")
      .sort(
        (a, b) =>
          position(objectRange(node, SH + "class", a)) -
          position(objectRange(node, SH + "class", b)),
      )
      .map((cls) => cls.value);
  /** The values of a constraint that count. */
  const values = (node: Term, predicate: string) =>
    predicate === SH + "property" ? properties(node) : objects(node, predicate);

  const isNodeShape = (node: Term) =>
    has(node, RDF + "type", SH + "NodeShape") ||
    has(node, SH + "property") ||
    has(node, SH + "targetClass");

  /** The classes whose instances a shape is for: those it names, and itself if it is also a class. */
  const targetClasses = (node: Term): string[] => {
    // A class is an IRI. A literal that spells one is not it.
    const stated = objects(node, SH + "targetClass")
      .filter((cls) => cls.termType === "NamedNode")
      .map((cls) => cls.value);
    const implicit =
      node.termType === "NamedNode" && isNodeShape(node) && has(node, RDF + "type", RDFS + "Class");
    return [...new Set(implicit ? [...stated, node.value] : stated)];
  };
  // Indexed once, from every shape that names a class or is one.
  const targeting = new Map<string, Term[]>();
  for (const subject of [
    ...subjects(SH + "targetClass"),
    ...subjects(RDF + "type", RDFS + "Class"),
  ])
    for (const cls of targetClasses(subject)) {
      const shapes = targeting.get(cls) ?? [];
      if (!shapes.some((shape) => shape.equals(subject))) targeting.set(cls, [...shapes, subject]);
    }
  /** The shapes that target a class, once each. */
  const shapesTargeting = (cls: string): readonly Term[] => targeting.get(cls) ?? [];

  /** Whether a named node is the subject of no triple, so the file does not say what shape it is. */
  const isUndescribed = (node: Term) =>
    node.termType === "NamedNode" && predicates(node).length === 0;

  /** A predicate as the Turtle at `range` writes it: `dc:title`, or the IRI itself where that is written out. */
  function written(range: Range | undefined, iri: string): string {
    const token = range && content.slice(range.start, range.end);
    return token && !token.startsWith("<") ? token : iri;
  }

  /**
   * What a property shape says of its path and name, before the names of a
   * shape are settled against each other. One with no path that can be read,
   * or no name to go by, is left out, with the reason.
   */
  function candidate(propertyShape: Term): Candidate | { skipped: string } {
    const pathNode = object(propertyShape, SH + "path");
    const parsed = pathNode && path(pathNode);
    const given = object(propertyShape, SH + "name");
    // Only a single predicate implies a name. Any other path needs sh:name.
    const name = given?.value ?? (parsed?.kind === "predicate" ? localName(parsed.iri) : undefined);
    if (pathNode && parsed && name !== undefined) {
      const source =
        parsed.kind === "predicate"
          ? objectRange(propertyShape, SH + "path", pathNode)
          : given && objectRange(propertyShape, SH + "name", given);
      // The local name of the path, then the predicate as the Turtle writes it.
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
