// Union selection for `sh:or` and `sh:xone`.

import type { DatasetCore, Term } from "@rdfjs/types";
import { shapeOf } from "../ir.ts";
import type { Model, Shape as ShapeModel, ValueType } from "../ir.ts";
import { ofAll, ofAny } from "./classes.ts";
import { FIRST, follow, isNil, isNode, isOfKind, sameTerm } from "./paths.ts";

/**
 * Match categories in priority order. An exact match uses the datatype,
 * an `sh:in` entry or a direct `rdf:type`. A subclass match is inherited.
 */
const FITS = ["exact", "inherited", "list", "kind", "node", "anything"] as const;
type Fit = (typeof FITS)[number];

/** Select the highest-ranked match. Declaration order breaks ties. */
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
 * Rank a member before mapping its properties. For object shapes, require
 * all explicit `sh:class` values. Otherwise, match any target class. A shape
 * with neither restriction accepts any IRI or blank node.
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
    case "instance":
      return fit(model, dataset, term, type.value) && ofAll(dataset, term, type.classes);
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
      return union ? fit(model, dataset, term, union.value) : classFit(term, shape, dataset);
    }
    case "undescribed":
      return undefined;
  }
}

function classFit(
  term: Term,
  { classes, targetClasses }: ShapeModel,
  dataset: DatasetCore,
): Fit | undefined {
  if (!isNode(term)) return undefined;
  if (classes.length > 0) return ofAll(dataset, term, classes);
  return targetClasses.length > 0 ? ofAny(dataset, term, targetClasses) : "node";
}
