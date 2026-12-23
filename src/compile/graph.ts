// Read declarations, RDF lists and SHACL property paths from the shapes graph.

import { DataFactory, type Store } from "n3";
import type { Term } from "@rdfjs/types";
import type { Path } from "../ir.ts";
import { RDF, SH } from "../namespaces.ts";

const nn = DataFactory.namedNode;

/** Distinguish a blank node from an IRI with the same text. */
export const termKey = (term: Term) => `${term.termType} ${term.value}`;

export const samePath = (a: Path | undefined, b: Path) => JSON.stringify(a) === JSON.stringify(b);

export type Reader = ReturnType<typeof reader>;

export function reader(store: Store) {
  const objects = (subject: Term, predicate: string): Term[] =>
    store.getObjects(subject, nn(predicate), null);
  const object = (subject: Term, predicate: string): Term | undefined =>
    objects(subject, predicate)[0];
  /** Test for a matching triple, optionally restricting the object to an IRI. */
  const has = (subject: Term, predicate: string, object?: string) =>
    store.countQuads(subject, nn(predicate), object ? nn(object) : null, null) > 0;
  const subjects = (predicate: string, object?: string): Term[] =>
    store.getSubjects(nn(predicate), object ? nn(object) : null, null);
  const predicates = (subject: Term): string[] =>
    store.getPredicates(subject, null, null).map((predicate) => predicate.value);

  /** Visit each list cell at most once, even if the list contains a cycle. */
  function cells(head: Term): Term[] {
    const seen = new Map<string, Term>();
    for (
      let cell: Term | undefined = head;
      cell && !seen.has(termKey(cell));
      cell = object(cell, RDF + "rest")
    )
      seen.set(termKey(cell), cell);
    return [...seen.values()];
  }

  /** The members of an RDF list, in order. */
  const list = (head: Term): Term[] => cells(head).flatMap((cell) => objects(cell, RDF + "first"));

  /** Parse a SHACL path, returning `undefined` for an unrecognized form. */
  function path(node: Term): Path | undefined {
    if (node.termType === "NamedNode") return { kind: "predicate", iri: node.value };
    if (has(node, RDF + "first")) return combined("sequence", list(node));
    const alternatives = object(node, SH + "alternativePath");
    if (alternatives) return combined("alternative", list(alternatives));
    for (const kind of ["inverse", "zeroOrMore", "oneOrMore", "zeroOrOne"] as const) {
      const inner = object(node, `${SH}${kind}Path`);
      const parsed = inner && path(inner);
      if (parsed) return { kind, path: parsed };
    }
  }

  function combined(kind: "sequence" | "alternative", nodes: Term[]): Path | undefined {
    const paths = nodes.map(path);
    return paths.every((each) => each !== undefined) ? { kind, paths } : undefined;
  }

  return { objects, object, has, subjects, predicates, cells, list, path };
}
