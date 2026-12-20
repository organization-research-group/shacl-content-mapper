import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Parser, Store } from "n3";
import { buildModel } from "../src/model.ts";
import { instantiate, ShapeError } from "../src/runtime.ts";
import { parseTurtle } from "../src/turtle.ts";

const parsed = parseTurtle(
  readFileSync(new URL("./fixtures/small.shapes.ttl", import.meta.url), "utf8"),
);
assert.ok(parsed.ok);
const { WidgetShape } = instantiate(buildModel(parsed.turtle));
assert.ok(WidgetShape);

const EX = "http://example.org/";
const data = (turtle: string) =>
  new Store(
    new Parser().parse(
      `@prefix ex: <${EX}> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .\n${turtle}`,
    ),
  );
// The generated interfaces are what type these objects in real use.
const widget = (store: Store, node: string) => WidgetShape.from(store, EX + node) as any;

test("accessors return what the generated types promise", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:weight 2.5 ; ex:tag "tandwiel"@nl ; ex:status "final" ;
      ex:size 3 ; ex:maker ex:m ; ex:part ex:w2 ; ex:origin [ ex:country "NL" ] ; ex:homepage <${EX}gear> .
    ex:w2 a ex:Widget ; ex:label "Tooth" ; ex:status "draft" .
    ex:m a ex:Maker ; ex:name "Ada" .`);
  const w = widget(store, "w");
  assert.equal(w.$shape, "WidgetShape");
  assert.equal(w.label, "Gear");
  assert.equal(w.weight, 2.5);
  assert.deepEqual(w.tag, [{ value: "tandwiel", language: "nl" }]);
  assert.equal(w.status, "final");
  assert.equal(w.size, 3);
  assert.equal(w.maker.fullName, "Ada");
  assert.equal(w.part[0].label, "Tooth");
  assert.equal(w.part[0].weight, undefined);
  assert.equal(w.origin.country, "NL");
  assert.equal(w.origin.$shape, null);
  assert.deepEqual(w.homepage, [`${EX}gear`]);
  assert.deepEqual(
    WidgetShape.all(store)
      .map((each: any) => each.label)
      .sort(),
    ["Gear", "Tooth"],
  );
});

test("reading a property that violates the shape throws", () => {
  const store = data(`
    ex:none a ex:Widget ; ex:status "final" .
    ex:two a ex:Widget ; ex:label "A", "B" ; ex:weight 1.0, 2.0 .
    ex:wrong a ex:Widget ; ex:label 42 ; ex:status "lost" ; ex:weight "heavy"^^xsd:decimal ; ex:homepage "text" .`);
  const reading = (node: string, property: string) => () => widget(store, node)[property];
  assert.throws(reading("none", "label"), /expected exactly 1 value\(s\), found 0/);
  assert.throws(reading("two", "label"), /expected exactly 1 value\(s\), found 2/);
  assert.throws(reading("two", "weight"), /expected at most 1 value\(s\), found 2/);
  assert.throws(reading("wrong", "label"), /is not a literal of datatype/);
  assert.throws(reading("wrong", "status"), /is not one of "draft", "final"/);
  assert.throws(reading("wrong", "weight"), /is not a valid number/);
  assert.throws(reading("wrong", "homepage"), ShapeError);
  // Wrapping is lazy: a broken node only fails where it is broken.
  assert.equal(reading("none", "status")(), "final");
});

test("union members that are shapes are told apart by target class", () => {
  const unionParsed = parseTurtle(`
    @prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <${EX}> .
    ex:Shelf a sh:NodeShape ; sh:property [ sh:path ex:holds ; sh:or ( ex:Book ex:Box ) ] .
    ex:Book a sh:NodeShape ; sh:targetClass ex:BookClass .
    ex:Box a sh:NodeShape ; sh:targetClass ex:BoxClass .`);
  assert.ok(unionParsed.ok);
  const { Shelf } = instantiate(buildModel(unionParsed.turtle));
  assert.ok(Shelf);
  const store = data(`
    ex:shelf ex:holds ex:b1, ex:x1 . ex:b1 a ex:BookClass . ex:x1 a ex:BoxClass .
    ex:odd ex:holds ex:untyped .`);
  const shapes = (Shelf.from(store, `${EX}shelf`) as any).holds.map((each: any) => each.$shape);
  assert.deepEqual(shapes.sort(), ["Book", "Box"]);
  assert.throws(
    () => (Shelf.from(store, `${EX}odd`) as any).holds,
    /is not a node for Book .*, or a node for Box/,
  );
});
