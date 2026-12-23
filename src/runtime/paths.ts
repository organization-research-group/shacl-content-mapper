// How a property path is followed through a dataset, and the questions
// asked of single terms on the way.

import type { DatasetCore, NamedNode, Term } from "@rdfjs/types";
import type { EnumValue, NodeKind, Path } from "../ir.ts";
import { RDF, RDFS } from "../namespaces.ts";

export const TYPE: Path = { kind: "predicate", iri: RDF + "type" };
export const SUBCLASS_OF: Path = { kind: "predicate", iri: RDFS + "subClassOf" };

/** From a node to the classes it is an instance of, as SHACL has it: its types and every class above them. */
export const CLASSES: Path = {
  kind: "sequence",
  paths: [TYPE, { kind: "zeroOrMore", path: SUBCLASS_OF }],
};

export const FIRST: Path = { kind: "predicate", iri: RDF + "first" };
const REST: Path = { kind: "predicate", iri: RDF + "rest" };

/**
 * The value nodes of a path: every node reached from `starts`, once each.
 * Backwards, the nodes that the path leads from to `starts`.
 */
export function follow(
  dataset: DatasetCore,
  path: Path,
  starts: Term[],
  backwards = false,
): Term[] {
  switch (path.kind) {
    case "predicate": {
      const predicate = namedNode(path.iri);
      return distinct(
        starts.flatMap((start) =>
          backwards
            ? [...dataset.match(null, predicate, start)].map((quad) => quad.subject)
            : // A literal has no outgoing triples.
              start.termType === "Literal"
              ? []
              : [...dataset.match(start, predicate, null)].map((quad) => quad.object),
        ),
      );
    }
    case "inverse":
      return follow(dataset, path.path, starts, !backwards);
    case "sequence":
      return (backwards ? [...path.paths].reverse() : path.paths).reduce(
        (nodes, part) => follow(dataset, part, nodes, backwards),
        starts,
      );
    case "alternative":
      return distinct(path.paths.flatMap((option) => follow(dataset, option, starts, backwards)));
    case "zeroOrOne":
    case "zeroOrMore":
    case "oneOrMore": {
      const step = (from: Term[]) => follow(dataset, path.path, from, backwards);
      if (path.kind === "zeroOrOne") return distinct([...starts, ...step(starts)]);
      return closure(path.kind === "zeroOrMore" ? starts : step(starts), step);
    }
  }
}

/** `seed` plus everything reachable from it by repeating `step`. Terminates on cycles. */
function closure(seed: Term[], step: (from: Term[]) => Term[]): Term[] {
  const reached = distinct(seed);
  const seen = new Set(reached.map(termKey));
  for (let frontier = reached; frontier.length > 0;) {
    frontier = step(frontier).filter((term) => !seen.has(termKey(term)));
    for (const term of frontier) seen.add(termKey(term));
    reached.push(...frontier);
  }
  return reached;
}

/**
 * The members of an RDF list, in order and with any that are repeated. There
 * are none to give if the list is not well formed: a cell without exactly one
 * first and one rest, or one that the list comes back to.
 */
export function listMembers(dataset: DatasetCore, head: Term): Term[] | undefined {
  const members: Term[] = [];
  const cells = new Set<string>();
  for (let cell = head; !isNil(cell);) {
    const [first, ...otherFirsts] = follow(dataset, FIRST, [cell]);
    const [rest, ...otherRests] = follow(dataset, REST, [cell]);
    const wellFormed = first && rest && otherFirsts.length + otherRests.length === 0;
    if (!wellFormed || cells.has(termKey(cell))) return undefined;
    cells.add(termKey(cell));
    members.push(first);
    cell = rest;
  }
  return members;
}

/** A minimal RDF/JS NamedNode, so the runtime needs no data factory. */
export function namedNode(value: string): NamedNode {
  return {
    termType: "NamedNode",
    value,
    equals: (other) => other?.termType === "NamedNode" && other.value === value,
  };
}

/** A term as a key: the same for two terms only if they are the same RDF term. */
export function termKey(term: Term): string {
  switch (term.termType) {
    case "Literal":
      return `${term.value} ${term.datatype.value} ${term.language} ${term.direction ?? ""}`;
    case "Quad":
      // A triple term has no value of its own, only its parts.
      return `Quad ${JSON.stringify([term.subject, term.predicate, term.object, term.graph].map(termKey))}`;
    default:
      return `${term.termType} ${term.value}`;
  }
}

const distinct = (terms: Term[]) => [
  ...new Map(terms.map((term) => [termKey(term), term])).values(),
];

export const isNode = (term: Term) =>
  term.termType === "NamedNode" || term.termType === "BlankNode";

export const isNil = (term: Term) => term.termType === "NamedNode" && term.value === RDF + "nil";

export const isOfKind = (term: Term, kinds: readonly NodeKind[]) =>
  kinds.some((kind) => kind === term.termType);

/** Whether a term is the one that a member of `sh:in` was written as. */
export function sameTerm(term: Term, value: EnumValue): boolean {
  if (value.kind === "iri") return term.termType === "NamedNode" && term.value === value.value;
  return (
    term.termType === "Literal" &&
    term.value === value.value &&
    term.datatype.value === value.datatype &&
    term.language === value.language &&
    (term.direction ?? "") === value.direction
  );
}
