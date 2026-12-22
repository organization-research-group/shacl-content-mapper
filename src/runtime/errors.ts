// How a mapping fails: the error a caller gets and the results that carry
// it, then the wording of what was expected and what was found instead.

import type { Term } from "@rdfjs/types";
import { IDENTIFIER, shapeOf } from "../ir.ts";
import type { Bounds, Model, NodeKind, Shape as ShapeModel, ValueType } from "../ir.ts";

/** A step from an object to one of its values: a property name, or a position in an RDF list. */
export type PathSegment = string | number;

/** A value that does not fit its shape. */
interface Cause {
  /** The node that has the value. */
  readonly node: Term;
  /** The shape that describes `node`: its name, or `null` for a blank-node shape. */
  readonly shape: string | null;
  /** The way to the value from the node that was to be mapped. It ends in a property of `node`, in a list position in one, or at `node`. */
  readonly path: readonly PathSegment[];
  readonly reason: string;
}

/** Why a node could not be mapped. */
export class ShapeError extends Error implements Cause {
  override name = "ShapeError";
  /** The node that was to be mapped. */
  readonly root: Term;
  readonly node: Term;
  readonly shape: string | null;
  readonly path: readonly PathSegment[];
  readonly reason: string;

  /** `own` is the end of the path that starts at `node`. It is empty where the node itself is at fault. */
  constructor(root: Term, { node, shape, path, reason }: Cause, own: readonly PathSegment[]) {
    // What is wrong is said from the node that has the value, then from the root where that is another.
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

export type Result<T> =
  | { readonly success: true; readonly value: T }
  | { readonly success: false; readonly errors: readonly [ShapeError, ...ShapeError[]] };

export interface MappingResult<T> {
  readonly values: readonly T[];
  /** One for each target that could not be mapped. */
  readonly errors: readonly ShapeError[];
}

/** Why a shape cannot map a node. */
export interface Failed {
  /** From the node to a value of its own that does not fit, or else to the node that `next` is about. Empty if it is the node that does not. */
  readonly path: readonly PathSegment[];
  /** Why the node that the path leads to cannot be mapped, where that is what is wrong. */
  readonly next?: Failed;
  /** The value at the end that does not fit. */
  readonly flaw: Omit<Cause, "path">;
}

export function shapeError(root: Term, failed: Failed): ShapeError {
  const path: PathSegment[] = [];
  let own: readonly PathSegment[] = [];
  for (let each: Failed | undefined = failed; each; each = each.next) {
    own = each.path;
    path.push(...own);
  }
  return new ShapeError(root, { ...failed.flaw, path }, own);
}

/** Stops the mapping: a value of the property being read does not fit. */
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

/** `at least 2 value(s)`, where `of` names what is counted. */
export function describeBounds({ min, max }: Bounds, of: string): string {
  if (min === max) return `exactly ${min} ${of}(s)`;
  if (max === null) return `at least ${min} ${of}(s)`;
  return min === 0 ? `at most ${max} ${of}(s)` : `${min} to ${max} ${of}s`;
}

/** What a value of a type is, as the end of "… is not …". */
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
      // An instance is a node, so that is said only where the value is more.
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

/** The members of a union: a shape by its name alone, since there may be many. */
const anyOf = (model: Model, members: readonly ValueType[]) =>
  `any of ${members.map((member) => (member.kind === "shape" ? member.name : expected(model, member))).join(", ")}`;

/** What a node is, after what it is not: `, and its type is <A>`. The types of a literal are no help. */
export function describeTypes(term: Term, types: readonly Term[]): string {
  if (term.termType === "Literal") return "";
  if (types.length === 0) return ", and has no type";
  return `, and its type is ${types.map(describeTerm).join(" and ")}`;
}
