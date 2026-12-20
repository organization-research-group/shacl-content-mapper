import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Model, Property, ShapeName } from "../src/ir.ts";
import { buildModel } from "../src/model.ts";
import { parseTurtle } from "../src/turtle.ts";

function model(turtle: string): Model {
  const result = parseTurtle(turtle);
  assert.ok(result.ok);
  return buildModel(result.turtle);
}

const small = model(readFileSync(new URL("./fixtures/small.shapes.ttl", import.meta.url), "utf8"));
const widget = small.shapes["WidgetShape" as ShapeName];
assert.ok(widget);
const property = (name: string): Property => {
  const found = widget.properties.find((candidate) => candidate.name === name);
  assert.ok(found, `no property ${name}`);
  return found;
};

test("named shapes are keyed by export name, in source order", () => {
  assert.deepEqual(Object.keys(small.shapes), ["WidgetShape", "MakerShape"]);
  assert.deepEqual(widget.targetClasses, ["http://example.org/Widget"]);
});

test("sh:minCount and sh:maxCount decide the cardinality", () => {
  assert.deepEqual(property("label").cardinality, { kind: "one" });
  assert.deepEqual(property("weight").cardinality, { kind: "optional" });
  assert.deepEqual(property("tag").cardinality, { kind: "many", min: 0, max: null });
});

test("value constraints decide the value type", () => {
  const XSD = "http://www.w3.org/2001/XMLSchema#";
  assert.deepEqual(property("label").value, {
    kind: "literal",
    datatype: `${XSD}string`,
    as: "string",
  });
  assert.deepEqual(property("weight").value, {
    kind: "literal",
    datatype: `${XSD}decimal`,
    as: "number",
  });
  assert.partialDeepStrictEqual(property("tag").value, { kind: "literal", as: "langString" });
  assert.deepEqual(property("size").value, {
    kind: "union",
    members: [
      { kind: "literal", datatype: `${XSD}integer`, as: "number" },
      { kind: "literal", datatype: `${XSD}string`, as: "string" },
    ],
  });
  assert.partialDeepStrictEqual(property("status").value, {
    kind: "enum",
    values: [
      { kind: "literal", value: "draft" },
      { kind: "literal", value: "final" },
    ],
  });
  assert.deepEqual(property("homepage").value, { kind: "iri" });
});

test("shapes are referenced by name, or embedded when they are blank nodes", () => {
  assert.deepEqual(
    property("part").value,
    { kind: "shape", name: "WidgetShape" },
    "recursive sh:node",
  );
  assert.deepEqual(
    property("maker").value,
    { kind: "shape", name: "MakerShape" },
    "sh:class with one shape targeting it",
  );
  const origin = property("origin").value;
  assert.equal(origin.kind, "inline");
  assert.deepEqual(origin.kind === "inline" && origin.shape.properties.map((p) => p.name), [
    "country",
  ]);
});

test("names come from sh:name, and from the path when sh:name collides", () => {
  assert.equal(small.shapes["MakerShape" as ShapeName]?.properties[0]?.name, "fullName");
  assert.deepEqual(
    widget.properties.map((p) => p.name),
    ["label", "weight", "tag", "status", "size", "maker", "part", "origin", "homepage", "docs"],
  );
});

test("what the type cannot express is recorded, not dropped silently", () => {
  assert.deepEqual(property("label").untyped, ["sh:pattern"]);
  assert.deepEqual(widget.skipped, [
    "anonymous property shape: only predicate paths are supported",
  ]);
});

test("a blank-node shape that refers to itself falls back to a term", () => {
  const { shapes } = model(`
    @prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <http://example.org/> .
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:p ; sh:node _:loop ] .
    _:loop sh:property [ sh:path ex:q ; sh:node _:loop ] .`);
  const [p] = shapes["S" as ShapeName]?.properties ?? [];
  assert.ok(p?.value.kind === "inline");
  assert.deepEqual(p.value.shape.properties[0]?.value, { kind: "term" });
});
