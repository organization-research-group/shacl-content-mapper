// How shapes and properties get their names in TypeScript.

import type { Path } from "../ir.ts";
import { samePath } from "./graph.ts";

export const localName = (iri: string) =>
  iri.slice(Math.max(iri.lastIndexOf("#"), iri.lastIndexOf("/"), iri.lastIndexOf(":")) + 1);
/**
 * Normalize names such as `CO₂` to `CO2` before splitting on punctuation.
 * Treat underscores and other connector punctuation as word boundaries.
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

/** Reserve `base` or the first unused numbered variant, starting at 2. */
export function unique(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  taken.add(name);
  return name;
}

/** Fields reserved by the runtime. */
const RESERVED = ["$shape", "$node", "toJSON"];

/** Preferred field name and ordered alternatives for conflicting paths. */
export interface NameCandidate {
  name: string;
  fallbacks: readonly string[];
  path: Path;
}

/** Collision resolution can change even a literal name, so widen it to `string`. */
export type Named<Candidate extends NameCandidate> = Omit<Candidate, "name"> & { name: string };

/**
 * When different paths request the same name, try the next fallback for
 * all of them in the same round. This keeps the result independent of the
 * order of those paths. Number remaining duplicates in source order after
 * reserving every name, so `title`, `title`, `title2` become `title`,
 * `title3`, `title2`.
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
