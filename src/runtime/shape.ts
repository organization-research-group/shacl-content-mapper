// Public API of a shape imported from a `.shapes.ttl` file.

import type { DatasetCore, Term } from "@rdfjs/types";
import type { Model, NamedShape } from "../ir.ts";
import type { MappingResult, Result } from "./errors.ts";
import { Mapping } from "./mapping.ts";
import { CLASSES, follow, namedNode } from "./paths.ts";

/** An IRI represented as a string. */
export type IRI = string;

/** A named shape that maps an RDF node and its nested values to `T`. */
export interface Shape<T> {
  /** TypeScript export name, such as `TrackShape`. */
  readonly name: string;
  /** IRI of the shape in the Turtle file. */
  readonly iri: IRI;
  /** Explicit and implicit target classes used by `all` and `safeAll`. */
  readonly targetClasses: readonly IRI[];
  /**
   * Map one node, including its nested objects. The node can be outside the
   * target classes. Any `sh:class` constraints still apply.
   * Throws the first `ShapeError` on failure.
   */
  from(dataset: DatasetCore, node: Term | IRI): T;
  /** Map each instance of a target class or subclass once. Throws the first `ShapeError`. */
  all(dataset: DatasetCore): T[];
  /** Map one node and return either its value or all mapping errors for that root. */
  safeFrom(dataset: DatasetCore, node: Term | IRI): Result<T>;
  /** Return the successfully mapped targets and all errors for the remaining targets. */
  safeAll(dataset: DatasetCore): MappingResult<T>;
}

/** Create the runtime exports for a compiled shapes file, keyed by TypeScript name. */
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

/** Follow the class path backwards to find distinct targets, including subclass instances. */
function targets(shape: NamedShape, dataset: DatasetCore): Term[] {
  return follow(dataset, CLASSES, shape.targetClasses.map(namedNode), true);
}
