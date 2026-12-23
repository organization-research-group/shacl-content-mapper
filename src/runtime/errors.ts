// Mapping errors and the result types returned by `safeFrom` and `safeAll`.

import type { Term } from "@rdfjs/types";
import { IDENTIFIER, shapeOf } from "../ir.ts";
import type { Bounds, Model, NodeKind, Shape as ShapeModel, ValueType } from "../ir.ts";

/** A property name or a zero-based RDF list index. */
export type PathSegment = string | number;

/** Details of a single mapping error. */
interface Cause {
  readonly node: Term;
  readonly shape: string | null;
  readonly path: readonly PathSegment[];
  readonly reason: string;
}

/** A failed mapping check, including the path from the requested root. */
export class ShapeError extends Error implements Cause {
  override name = "ShapeError";
  /** The node passed to `from` or `safeFrom`, or the target selected by `all` or `safeAll`. */
  readonly root: Term;
  /** The node where the check failed. */
  readonly node: Term;
  /** Exported shape name, or `null` for an inline shape. */
  readonly shape: string | null;
  /** Property names and list indices from the root. An empty path points to the root itself. */
  readonly path: readonly PathSegment[];
  /** Description of the failed check without the node or path prefix. */
  readonly reason: string;

  /** `own` is the part of `path` relative to `node`. A class error on `node` has no local path. */
  constructor(root: Term, { node, shape, path, reason }: Cause, own: readonly PathSegment[]) {
    // For nested errors, append the full path after the local error message.
    const from =
      own.length < path.length
        ? ` (${pathText(path).replace(/^\./, "")} of ${describeTerm(root)})`
        : "";
    super(
      `${shape ?? "(anonymous shape)"}${pathText(own)} of ${describeTerm(node)}: ${reason}${from}`,
    );
    this.root = root;
    this.node = node;
    this.shape = shape;
    this.path = path;
    this.reason = reason;
  }
}

/** `safeFrom` returns the mapped root or a nonempty list of errors, nearest nodes first. */
export type Result<T> =
  | { readonly success: true; readonly value: T }
  | { readonly success: false; readonly errors: readonly [ShapeError, ...ShapeError[]] };

/** Batch result from `safeAll`. A failed target can produce several errors. */
export interface MappingResult<T> {
  /** Fully mapped targets, each included once. */
  readonly values: readonly T[];
  /** All errors for failed targets. Use `error.root` to group them by target. */
  readonly errors: readonly ShapeError[];
}

/** Abort conversion of the current value. */
export type Fail = (reason: string) => never;

/** `.part[0]["ex:alias"]` */
const pathText = (path: readonly PathSegment[]) =>
  path
    .map((segment) =>
      typeof segment === "string" && IDENTIFIER.test(segment)
        ? `.${segment}`
        : `[${JSON.stringify(segment)}]`,
    )
    .join("");

export function describeTerm(term: Term): string {
  if (term.termType === "Quad")
    return `<<( ${[term.subject, term.predicate, term.object].map(describeTerm).join(" ")} )>>`;
  if (term.termType === "Literal") return `${JSON.stringify(term.value)}^^<${term.datatype.value}>`;
  return term.termType === "BlankNode" ? `_:${term.value}` : `<${term.value}>`;
}

const KIND_NAMES: Record<NodeKind, string> = {
  NamedNode: "an IRI",
  BlankNode: "a blank node",
  Literal: "a literal",
};

/** `an IRI or a blank node` */
export const describeKinds = (kinds: readonly NodeKind[]) =>
  kinds.map((kind) => KIND_NAMES[kind]).join(" or ") ||
  "any kind of term the shape allows, which is none";

/** `an instance of <A> and <B>` */
export const describeInstance = (classes: readonly string[], conjunction: "and" | "or" = "and") =>
  `an instance of ${classes.map((cls) => `<${cls}>`).join(` ${conjunction} `)}`;

function describeClasses({ classes, targetClasses }: ShapeModel): string {
  if (classes.length > 0) return ` (${describeInstance(classes)})`;
  return targetClasses.length > 0 ? ` (${describeInstance(targetClasses, "or")})` : "";
}

/** Format a count range in units such as values or distinct list members. */
export function describeBounds({ min, max }: Bounds, of: string): string {
  if (min === max) return `exactly ${min} ${of}(s)`;
  if (max === null) return `at least ${min} ${of}(s)`;
  return min === 0 ? `at most ${max} ${of}(s)` : `${min} to ${max} ${of}s`;
}

/** Describe the expected value in a type mismatch message. */
export function expected(model: Model, type: ValueType): string {
  switch (type.kind) {
    case "literal":
      return `a literal of datatype <${type.datatype}>`;
    case "nodeKind":
      return describeKinds(type.of);
    case "only":
      return `${describeKinds(type.of)} that is ${expected(model, type.value)}`;
    case "instance": {
      const instance = describeInstance(type.classes);
      // Class membership already implies that the term is a node.
      return type.value.kind === "nodeKind"
        ? instance
        : `${expected(model, type.value)} that is ${instance}`;
    }
    case "term":
      return "a term";
    case "enum":
      return `one of ${type.values.map((value) => JSON.stringify(value.value)).join(", ")}`;
    case "list":
      return `an RDF list of ${expected(model, type.member)}`;
    case "union":
      return anyOf(model, type.members);
    case "shape":
    case "inline": {
      const { union, shape, name } = shapeOf(model, type);
      if (union) return expected(model, union.value);
      return `a node for ${name ?? "an anonymous shape"}${describeClasses(shape)}`;
    }
    case "undescribed":
      return `a node for <${type.iri}>, which the shapes file does not describe`;
  }
}

/** Use the exported names of union members to keep long lists readable. */
const anyOf = (model: Model, members: readonly ValueType[]) =>
  `any of ${members.map((member) => (member.kind === "shape" ? member.name : expected(model, member))).join(", ")}`;

/** Include the actual RDF types when a node fails a class or union check. */
export function describeTypes(term: Term, types: readonly Term[]): string {
  if (term.termType === "Literal") return "";
  if (types.length === 0) return ", and has no type";
  return `, and its type is ${types.map(describeTerm).join(" and ")}`;
}
