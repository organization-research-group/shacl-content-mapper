import assert from "node:assert/strict";
import test from "node:test";
import type { Path } from "../src/ir.ts";
import { transformShapes } from "../src/compile/transform.ts";
import { camelCase, pascalCase, propertyNames, type NameCandidate } from "../src/compile/names.ts";
import { PREFIXES } from "./helpers.ts";

const predicate = (iri: string): Path => ({ kind: "predicate", iri });
/** A candidate as a property shape with a single predicate gives it. */
const candidate = (prefix: string, local: string, name = local): NameCandidate => ({
  name,
  fallbacks: [local, `${prefix}:${local}`],
  path: predicate(`http://example.org/${prefix}/${local}`),
});
const names = (candidates: NameCandidate[]) => propertyNames(candidates).map(({ name }) => name);

test("a number given to a repeated name stays clear of a name another path has, in any order", () => {
  const title = candidate("dc", "title");
  const title2 = candidate("dc", "title2");
  for (const order of [
    [title, title, title2],
    [title, title2, title],
    [title2, title, title],
  ]) {
    const named = propertyNames(order);
    // Each stays where it was, and title2 is still the name of its own path.
    assert.deepEqual(
      named.map(({ path }) => path),
      order.map(({ path }) => path),
    );
    assert.deepEqual(
      named.filter(({ path }) => path === title2.path).map(({ name }) => name),
      ["title2"],
    );
    assert.deepEqual(
      named.filter(({ path }) => path === title.path).map(({ name }) => name),
      ["title", "title3"],
    );
  }
});

test("a name that two paths share gives way for both, a round at a time", () => {
  const dc = candidate("dc", "title", "name");
  const schema = candidate("schema", "title", "name");
  const other = candidate("ex", "other", "name");
  // The first fallback sets ex:other apart. The two titles need the second.
  assert.deepEqual(names([dc, schema, other]), ["dc:title", "schema:title", "other"]);
  assert.deepEqual(names([other, schema, dc]), ["other", "schema:title", "dc:title"]);
  // Both give way in the same round, so neither is left holding `name`.
  assert.deepEqual(names([dc, other]), ["title", "other"]);
  // With no fallback left the name stays, and is numbered.
  const sequence: NameCandidate = {
    name: "name",
    fallbacks: [],
    path: { kind: "sequence", paths: [] },
  };
  assert.deepEqual(names([sequence, dc]), ["name", "title"]);
  assert.deepEqual(names([sequence, { ...sequence, path: predicate("http://example.org/p") }]), [
    "name",
    "name2",
  ]);
});

test("the fields of a mapped object are names that are taken", () => {
  assert.deepEqual(
    names([candidate("ex", "toJSON"), candidate("ex", "$node"), candidate("ex", "$node2")]),
    ["toJSON2", "$node3", "$node2"],
  );
});

test("a candidate whose type fixes its name is not typed with that name once it has another", () => {
  const reserved = { name: "toJSON", fallbacks: [], path: predicate("http://example.org/toJSON") };
  const [renamed] = propertyNames([{ ...reserved, name: "toJSON" as const, source: 7 }]);
  assert.ok(renamed);
  // The type says no more than that it is a name. Declared as the literal, this would not compile.
  const widened: string extends typeof renamed.name ? true : false = true;
  assert.ok(widened);
  assert.equal(renamed.name, "toJSON2");
  // The rest of the candidate is as it was given.
  const source: number = renamed.source;
  assert.equal(source, 7);
});

test("a name is a JavaScript identifier, whatever the IRI or sh:name has in it", () => {
  for (const [text, pascal, camel] of [
    ["CO₂", "CO2", "co2"],
    ["x½", "X12", "x12"],
    ["²", "_2", "_2"],
    ["Ⅳa", "IVa", "iVa"],
    ["track_number", "TrackNumber", "trackNumber"],
    // An accent written as a character of its own stays with its letter.
    ["cafe\u0301 name", "CaféName", "caféName"],
    ["हिन्दी", "हिन्दी", "हिन्दी"],
    ["日本", "日本", "日本"],
    ["…", "_", "_"],
  ] as const) {
    assert.equal(pascalCase(text), pascal);
    assert.equal(camelCase(text), camel);
    for (const name of [pascal, camel])
      assert.doesNotThrow(() => new Function(`const ${name} = 1;`));
  }
});

test("a predicate that is used as a name is quoted unless it is an identifier", () => {
  const { text } = transformShapes(`${PREFIXES}
    @prefix a: <http://example.org/a/> . @prefix b: <http://example.org/b/> .
    ex:CO₂ a sh:NodeShape ; sh:property [ sh:path a:x₂ ] , [ sh:path b:x₂ ] .`);
  assert.match(text, /export interface CO2 /);
  assert.match(text, /readonly "a:x₂": /);
  assert.match(text, /readonly "b:x₂": /);
});
