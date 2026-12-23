// Property path traversal, RDF list traversal and term identity.

import type { DatasetCore, NamedNode, Term } from "@rdfjs/types";
import type { EnumValue, NodeKind, Path } from "../ir.ts";
import { RDF, RDFS } from "../namespaces.ts";

export const TYPE: Path = { kind: "predicate", iri: RDF + "type" };
export const SUBCLASS_OF: Path = { kind: "predicate", iri: RDFS + "subClassOf" };

/** Follow `rdf:type` and zero or more `rdfs:subClassOf` edges. */
export const CLASSES: Path = {
  kind: "sequence",
  paths: [TYPE, { kind: "zeroOrMore", path: SUBCLASS_OF }],
};

export const FIRST: Path = { kind: "predicate", iri: RDF + "first" };
const REST: Path = { kind: "predicate", iri: RDF + "rest" };

/**
 * Return distinct endpoints of `path` from `starts`. Reverse traversal
 * finds the subjects that reach `starts` along the same path.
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
 * Preserve list order and duplicates. Return `undefined` for a cycle or a
 * cell without exactly one `rdf:first` and one `rdf:rest`.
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

/** Key for deduplicating paths and caching objects by RDF term identity. */
export function termKey(term: Term): string {
  switch (term.termType) {
    case "Literal":
      return `${term.value} ${term.datatype.value} ${term.language} ${term.direction ?? ""}`;
    case "Quad":
      // All triple terms have an empty `value`, so compare their components recursively.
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

/** Match an `sh:in` entry before converting literals to JavaScript values. */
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
