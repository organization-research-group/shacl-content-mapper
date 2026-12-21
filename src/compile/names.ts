// How shapes and properties get their names in TypeScript.

export const localName = (iri: string) =>
  iri.slice(Math.max(iri.lastIndexOf("#"), iri.lastIndexOf("/"), iri.lastIndexOf(":")) + 1);
const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const identifier = (text: string) => (/^[\p{L}_]/u.test(text) ? text : `_${text}`);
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
