// Whether a node is an instance of a class, by its types and the
// `rdfs:subClassOf` triples in the dataset.

import type { DatasetCore, Term } from "@rdfjs/types";
import { SUBCLASS_OF, TYPE, follow, isNode } from "./paths.ts";

/** How a node is an instance: by a type of its own, or by a class above one. */
type Membership = "exact" | "inherited";

/** How a term is an instance of each of some classes, in their order. */
function memberships(
  dataset: DatasetCore,
  term: Term,
  classes: readonly string[],
): (Membership | undefined)[] {
  if (!isNode(term)) return classes.map(() => undefined);
  const types = follow(dataset, TYPE, [term]);
  let above: Term[] | undefined;
  return classes.map((cls) => {
    // A class is an IRI. A literal that spells one is not it.
    const among = (terms: Term[]) =>
      terms.some((each) => each.termType === "NamedNode" && each.value === cls);
    if (among(types)) return "exact";
    above ??= follow(dataset, { kind: "oneOrMore", path: SUBCLASS_OF }, types);
    return among(above) ? "inherited" : undefined;
  });
}

/** How a term is an instance of at least one of the classes, as a target is. */
export function ofAny(
  dataset: DatasetCore,
  term: Term,
  classes: readonly string[],
): Membership | undefined {
  const each = memberships(dataset, term, classes);
  return each.includes("exact") ? "exact" : each.find((membership) => membership);
}

/** How a term is an instance of all of the classes, as `sh:class` requires. */
export function ofAll(
  dataset: DatasetCore,
  term: Term,
  classes: readonly string[],
): Membership | undefined {
  const each = memberships(dataset, term, classes);
  if (each.includes(undefined)) return undefined;
  return each.includes("inherited") ? "inherited" : "exact";
}

/** The classes that a term is not an instance of. */
export const missing = (dataset: DatasetCore, term: Term, classes: readonly string[]): string[] => {
  const each = memberships(dataset, term, classes);
  return classes.filter((_, i) => !each[i]);
};
