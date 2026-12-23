// How shapes and properties get their names in TypeScript.

import type { Path } from "../ir.ts";
import { samePath } from "./graph.ts";

export const localName = (iri: string) =>
  iri.slice(Math.max(iri.lastIndexOf("#"), iri.lastIndexOf("/"), iri.lastIndexOf(":")) + 1);
/**
 * The runs of characters that a JavaScript identifier may have, without the
 * underscore and its like. NFKC first writes a character such as `₂`, which an
 * identifier may not have, as the plain `2`.
 */
const words = (text: string) =>
  text.normalize("NFKC").match(/(?:(?!\p{Pc})\p{ID_Continue})+/gu) ?? [];
const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const identifier = (text: string) => (/^[\p{ID_Start}_]/u.test(text) ? text : `_${text}`);
export const pascalCase = (text: string) => identifier(words(text).map(capitalize).join(""));

/** "creation date" -> creationDate, "DOI" -> doi, "ISBN-10" -> isbn10, "isPartOf" -> isPartOf */
export function camelCase(text: string): string {
  const [head = "", ...tail] = words(text);
  const first =
    head === head.toUpperCase() ? head.toLowerCase() : head.charAt(0).toLowerCase() + head.slice(1);
  return identifier(first + tail.map(capitalize).join(""));
}

/** `base`, or `base` with the first number from 2 that makes it a name not yet taken. Takes the name. */
export function unique(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  taken.add(name);
  return name;
}

/** The fields that the runtime gives every mapped object, which no property can be called. */
const RESERVED = ["$shape", "$node", "toJSON"];

/** What a property asks to be called, and what that name gives way to, in turn, while another path has it. */
export interface NameCandidate {
  name: string;
  fallbacks: readonly string[];
  path: Path;
}

/** A candidate under the name it ended up with, which need not be the one it asked for. */
export type Named<Candidate extends NameCandidate> = Omit<Candidate, "name"> & { name: string };

/**
 * The candidates in the same order, each with the name it ends up with.
 *
 * A name that two paths share gives way for both: to the first fallback, and
 * if that is shared as well, to the second. Each round is decided from the
 * names as they stood before it, so the order of the candidates does not
 * matter. Candidates with the same path keep the name, since they read the
 * same values whatever their order.
 *
 * Of those that still share a name, the first keeps it and the rest get a
 * number. The number is chosen with every name known, so that it is not what
 * another property is called.
 */
export function propertyNames<Candidate extends NameCandidate>(
  candidates: readonly Candidate[],
): Named<Candidate>[] {
  let current: Named<Candidate>[] = [...candidates];
  for (const round of [0, 1]) {
    current = current.map((candidate) => {
      const clash = current.some(
        (other) => other.name === candidate.name && !samePath(other.path, candidate.path),
      );
      if (!clash) return candidate;
      return { ...candidate, name: candidate.fallbacks[round] ?? candidate.name };
    });
  }

  const taken = new Set([...RESERVED, ...current.map(({ name }) => name)]);
  const seen = new Set(RESERVED);
  return current.map((candidate) => {
    if (seen.has(candidate.name)) return { ...candidate, name: unique(candidate.name, taken) };
    seen.add(candidate.name);
    return candidate;
  });
}
