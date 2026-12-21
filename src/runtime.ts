// The runtime half: the types the generated module refers to, and the code
// that maps an RDF/JS dataset to objects of those types, according to the
// model the types came from. The code is in runtime/. What is public is
// re-exported here, by name.

import type { BlankNode, DatasetCore, Literal, Term } from "@rdfjs/types";
import type { Model, Shape as ShapeModel } from "./ir.ts";
import type { MappingResult, Result } from "./runtime/errors.ts";
import { Mapping } from "./runtime/mapping.ts";
import { CLASSES, follow, namedNode } from "./runtime/paths.ts";

export type { BlankNode, Literal, Model, Term };
export { ShapeError } from "./runtime/errors.ts";
export type { MappingResult, PathSegment, Result } from "./runtime/errors.ts";
export type { DateValue, LangString } from "./runtime/literals.ts";

/** An IRI, as a string. */
export type IRI = string;

export interface Shape<T> {
  readonly name: string;
  readonly iri: IRI;
  readonly targetClasses: readonly IRI[];
  /** Maps a node, whatever its type. Throws a `ShapeError` if it, or a node it leads to, does not fit. */
  from(dataset: DatasetCore, node: Term | IRI): T;
  /** Maps every node whose `rdf:type` is one of the target classes. Throws the `ShapeError` of the first that does not fit. */
  all(dataset: DatasetCore): T[];
  /** As `from`, with a node that does not fit returned as an error. */
  safeFrom(dataset: DatasetCore, node: Term | IRI): Result<T>;
  /** As `all`, with the targets that fit beside an error for each of the others. */
  safeAll(dataset: DatasetCore): MappingResult<T>;
}

/** Model -> shape objects, keyed by exported name. */
export function instantiate(model: Model): Record<string, Shape<unknown>> {
  return Object.fromEntries(
    Object.values(model.shapes).map((shape): [string, Shape<unknown>] => [
      shape.name,
      {
        name: shape.name,
        iri: shape.iri,
        targetClasses: shape.targetClasses,
        from: (dataset, node) => orThrow(new Mapping(model, dataset).root(shape, asTerm(node))),
        all(dataset) {
          const mapping = new Mapping(model, dataset);
          return targets(shape, dataset).map((node) => orThrow(mapping.root(shape, node)));
        },
        safeFrom: (dataset, node) => new Mapping(model, dataset).root(shape, asTerm(node)),
        safeAll(dataset) {
          const mapping = new Mapping(model, dataset);
          const results = targets(shape, dataset).map((node) => mapping.root(shape, node));
          return {
            values: results.flatMap((result) => (result.success ? [result.value] : [])),
            errors: results.flatMap((result) => (result.success ? [] : result.errors)),
          };
        },
      },
    ]),
  );
}

const asTerm = (node: Term | IRI) => (typeof node === "string" ? namedNode(node) : node);

function orThrow<T>(result: Result<T>): T {
  if (result.success) return result.value;
  throw result.errors[0];
}

/** The instances of the shape's target classes, subclasses included, once each. */
function targets(shape: ShapeModel, dataset: DatasetCore): Term[] {
  return follow(dataset, CLASSES, shape.targetClasses.map(namedNode), true);
}
