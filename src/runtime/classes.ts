// Class membership follows `rdf:type` and `rdfs:subClassOf` in the data graph.

import type { DatasetCore, Term } from "@rdfjs/types";
import { SUBCLASS_OF, TYPE, follow, isNode } from "./paths.ts";

/** Direct class matches outrank inherited matches during union selection. */
type Membership = "exact" | "inherited";

/** Return one membership result per requested class, in input order. */
function memberships(
  dataset: DatasetCore,
  term: Term,
  classes: readonly string[],
): (Membership | undefined)[] {
  if (!isNode(term)) return classes.map(() => undefined);
  const types = follow(dataset, TYPE, [term]);
  let above: Term[] | undefined;
  return classes.map((cls) => {
    // Only IRIs can identify classes.
    const among = (terms: Term[]) =>
      terms.some((each) => each.termType === "NamedNode" && each.value === cls);
    if (among(types)) return "exact";
    above ??= follow(dataset, { kind: "oneOrMore", path: SUBCLASS_OF }, types);
    return among(above) ? "inherited" : undefined;
  });
}

/** Match any target class, preferring a direct match. */
export function ofAny(
  dataset: DatasetCore,
  term: Term,
  classes: readonly string[],
): Membership | undefined {
  const each = memberships(dataset, term, classes);
  return each.includes("exact") ? "exact" : each.find((membership) => membership);
}

/** Require every `sh:class`. The match is exact only if all classes match directly. */
export function ofAll(
  dataset: DatasetCore,
  term: Term,
  classes: readonly string[],
): Membership | undefined {
  const each = memberships(dataset, term, classes);
  if (each.includes(undefined)) return undefined;
  return each.includes("inherited") ? "inherited" : "exact";
}

/** Return the required classes missing from the node's type hierarchy. */
export const missing = (dataset: DatasetCore, term: Term, classes: readonly string[]): string[] => {
  const each = memberships(dataset, term, classes);
  return classes.filter((_, i) => !each[i]);
};
