// Which member of a union a term is read as.

import type { DatasetCore, Term } from "@rdfjs/types";
import { shapeOf } from "../ir.ts";
import type { Model, Shape as ShapeModel, ValueType } from "../ir.ts";
import { FIRST, SUBCLASS_OF, TYPE, follow, isNil, isNode, isOfKind, sameTerm } from "./paths.ts";

/**
 * The ways a union member can claim a term, from the closest. A literal of the
 * member's datatype, one of its enumerated values or a node whose type is its
 * target class is exact. A node whose type is a subclass of the target class
 * is inherited. The rest say less each: that the term is a list, a kind of
 * term, a node, or nothing at all.
 */
const FITS = ["exact", "inherited", "list", "kind", "node", "anything"] as const;
type Fit = (typeof FITS)[number];

/** The union member with the closest claim to a term, and of several as close, the first. */
export function choose(
  model: Model,
  dataset: DatasetCore,
  term: Term,
  members: readonly ValueType[],
): { member: ValueType; fit: Fit } | undefined {
  let chosen: { member: ValueType; fit: Fit } | undefined;
  for (const member of members) {
    const claim = fit(model, dataset, term, member);
    if (claim && (!chosen || FITS.indexOf(claim) < FITS.indexOf(chosen.fit)))
      chosen = { member, fit: claim };
  }
  return chosen;
}

/**
 * How a union member claims a term, if it does, judged without reading the
 * term's properties. Shapes are told apart by target class, the only cheap
 * signal. A shape without one claims any node.
 */
function fit(model: Model, dataset: DatasetCore, term: Term, type: ValueType): Fit | undefined {
  const when = (claims: boolean, fit: Fit) => (claims ? fit : undefined);
  switch (type.kind) {
    case "literal":
      return when(term.termType === "Literal" && term.datatype.value === type.datatype, "exact");
    case "nodeKind":
      return when(isOfKind(term, type.of), "kind");
    case "only":
      return isOfKind(term, type.of) ? fit(model, dataset, term, type.value) : undefined;
    case "term":
      return "anything";
    case "enum":
      return when(
        type.values.some((value) => sameTerm(term, value)),
        "exact",
      );
    case "list":
      return when(isNil(term) || follow(dataset, FIRST, [term]).length > 0, "list");
    case "union":
      return choose(model, dataset, term, type.members)?.fit;
    case "shape":
    case "inline": {
      const { union, shape } = shapeOf(model, type);
      return union ? fit(model, dataset, term, union.value) : targetFit(term, shape, dataset);
    }
    case "undescribed":
      return undefined;
  }
}

function targetFit(
  term: Term,
  { targetClasses }: ShapeModel,
  dataset: DatasetCore,
): Fit | undefined {
  if (!isNode(term)) return undefined;
  if (targetClasses.length === 0) return "node";
  // A class is an IRI. A literal that spells one is not it.
  const targeted = (classes: Term[]) =>
    classes.some((cls) => cls.termType === "NamedNode" && targetClasses.includes(cls.value));
  const types = follow(dataset, TYPE, [term]);
  if (targeted(types)) return "exact";
  const above = follow(dataset, { kind: "oneOrMore", path: SUBCLASS_OF }, types);
  return targeted(above) ? "inherited" : undefined;
}
