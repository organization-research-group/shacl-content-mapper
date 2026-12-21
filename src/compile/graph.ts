// What the compiler asks of a parsed graph: the values of a predicate, the
// members of an RDF list, and a SHACL property path as the model holds it.
// Predicates and classes are given as IRIs.

import { DataFactory, type Store } from "n3";
import type { Term } from "@rdfjs/types";
import type { Path } from "../ir.ts";
import { RDF, SH } from "../namespaces.ts";

const nn = DataFactory.namedNode;

/** A term as a key. A blank node and an IRI can have the same value, so the kind of term is part of it. */
export const termKey = (term: Term) => `${term.termType} ${term.value}`;

export const samePath = (a: Path | undefined, b: Path) => JSON.stringify(a) === JSON.stringify(b);

export type Reader = ReturnType<typeof reader>;

/** Queries over one store. */
export function reader(store: Store) {
  /** The objects of a predicate: of one subject, or of every subject where that is `null`. */
  const objects = (subject: Term | null, predicate: string): Term[] =>
    store.getObjects(subject, nn(predicate), null);
  const object = (subject: Term, predicate: string): Term | undefined =>
    objects(subject, predicate)[0];
  /** Whether the subject has the predicate, with that object if one is given. */
  const has = (subject: Term, predicate: string, object?: string) =>
    store.countQuads(subject, nn(predicate), object ? nn(object) : null, null) > 0;
  /** The subjects that have the predicate, with that object if one is given. */
  const subjects = (predicate: string, object?: string): Term[] =>
    store.getSubjects(nn(predicate), object ? nn(object) : null, null);
  /** The predicates that the subject has. */
  const predicates = (subject: Term): string[] =>
    store.getPredicates(subject, null, null).map((predicate) => predicate.value);

  /** The cells of an RDF list, up to its end or to a cell it has been through already. */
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

  /** The SHACL property path written at a node, if it is one. */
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
