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
    new Parser().parse(`
      @prefix ex: <${EX}> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
      @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
      ${turtle}`),
  );
// The generated interfaces are what type these objects in real use.
const widget = (store: Store, node: string) => WidgetShape.from(store, EX + node) as any;

test("accessors return what the generated types promise", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:weight 2.5 ; ex:tag "tandwiel"@nl ; ex:status "final" ;
      ex:size 3 ; ex:maker ex:m ; ex:part ex:w2 ; ex:origin [ ex:country "NL" ] ; ex:homepage <${EX}gear> .
    ex:w2 a ex:Widget ; ex:label "Tooth" ; ex:status "draft" .
    ex:m a ex:Maker ; ex:name "Ada" ; ex:alias "A" ; <${EX}alt/alias> "B" .`);
  const w = widget(store, "w");
  assert.equal(w.$shape, "WidgetShape");
  assert.equal(w.label, "Gear");
  assert.equal(w.weight, 2.5);
  assert.deepEqual(w.tag, [{ value: "tandwiel", language: "nl" }]);
  assert.equal(w.status, "final");
  assert.equal(w.size, 3);
  assert.equal(w.maker.fullName, "Ada");
  assert.deepEqual(w.maker["ex:alias"], ["A"]);
  assert.deepEqual(w.maker["alt:alias"], ["B"]);
  assert.equal(w.part[0].label, "Tooth");
  assert.equal(w.part[0].weight, undefined);
  assert.equal(w.origin.country, "NL");
  assert.equal(w.origin.$shape, null);
  assert.deepEqual(w.homepage, [`${EX}gear`]);
  assert.equal(w.makerName, "Ada");
  assert.deepEqual(
    w.part[0].partOf.map((each: any) => each.label),
    ["Gear"],
  );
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

test("properties are the object's own, so a copy has them", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" .
    ex:none a ex:Widget ; ex:status "final" .`);
  const w = widget(store, "w");
  assert.deepEqual(Object.keys(w).slice(0, 4), ["$shape", "$node", "label", "weight"]);
  const copy = { ...w };
  assert.equal(copy.label, "Gear");
  assert.equal(copy.toJSON, undefined);
  // Copying reads every property.
  assert.throws(
    () => ({ ...widget(store, "none") }),
    /WidgetShape\.label .* expected exactly 1 value\(s\), found 0/,
  );
});

test("JSON holds nested shapes in full, and stops where the data loops", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:part ex:w2 ; ex:origin [ ex:country "NL" ] .
    ex:w2 a ex:Widget ; ex:label "Tooth" ; ex:status "draft" .
    ex:none a ex:Widget ; ex:status "final" .`);
  const json = JSON.parse(JSON.stringify(widget(store, "w")));
  const node = { termType: "NamedNode", value: `${EX}w` };
  assert.partialDeepStrictEqual(json, {
    $shape: "WidgetShape",
    $node: node,
    label: "Gear",
    tag: [],
    partOf: [],
  });
  assert.deepEqual(json.origin.country, "NL");
  assert.equal(json.part[0].label, "Tooth");
  // w2 is part of w, which is being written further up.
  assert.deepEqual(json.part[0].partOf, [{ $shape: "WidgetShape", $node: node }]);
  assert.throws(() => JSON.stringify(widget(store, "none")), ShapeError);
});

test("a literal must have the lexical form of its datatype", () => {
  const lexical = parseTurtle(`
    @prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <${EX}> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
    ex:Reading a sh:NodeShape ;
      sh:property [ sh:path ex:integer ; sh:datatype xsd:integer ] ;
      sh:property [ sh:path ex:decimal ; sh:datatype xsd:decimal ] ;
      sh:property [ sh:path ex:double ; sh:datatype xsd:double ] ;
      sh:property [ sh:path ex:dateTime ; sh:datatype xsd:dateTime ] ;
      sh:property [ sh:path ex:dateTimeStamp ; sh:datatype xsd:dateTimeStamp ] .`);
  assert.ok(lexical.ok);
  const { Reading } = instantiate(buildModel(lexical.turtle));
  assert.ok(Reading);
  /** The values of the property named after a datatype, for literals with the given lexical forms. */
  const read = (datatype: string, ...forms: string[]) => {
    const literals = forms.map((form) => `"${form}"^^xsd:${datatype}`);
    return (Reading.from(data(`ex:r ex:${datatype} ${literals.join(", ")} .`), `${EX}r`) as any)[
      datatype
    ];
  };
  const rejects = (datatype: string, what: RegExp, forms: string[]) => {
    for (const form of forms)
      assert.throws(() => read(datatype, form), what, `"${form}" as xsd:${datatype}`);
  };

  assert.deepEqual(read("integer", "42", "-7", "+0010"), [42, -7, 10]);
  rejects("integer", /is not a valid number/, ["1.5", "0x10", "1e3", " 1", ""]);
  assert.deepEqual(read("decimal", "1.5", "-.5", "3."), [1.5, -0.5, 3]);
  rejects("decimal", /is not a valid number/, ["1e3", "INF", "1,5", "."]);
  assert.deepEqual(read("double", "1.5e3", "INF", "-INF", "NaN"), [1500, Infinity, -Infinity, NaN]);
  rejects("double", /is not a valid number/, ["Infinity", "0x10", "1e", "inf"]);

  // So that a time read in the local zone would not be the same as one read as UTC.
  process.env.TZ = "America/New_York";
  const instants = (datatype: string, ...forms: string[]) =>
    read(datatype, ...forms).map((date: Date) => date.toISOString());
  assert.deepEqual(
    instants(
      "dateTime",
      "2020-03-07T12:30:00Z",
      "2020-03-07T12:30:00",
      "2020-03-07T12:30:00.25+02:00",
      "2020-03-07T24:00:00-00:30",
      "-0044-03-15T00:00:00Z",
    ),
    [
      "2020-03-07T12:30:00.000Z",
      "2020-03-07T12:30:00.000Z",
      "2020-03-07T10:30:00.250Z",
      "2020-03-08T00:30:00.000Z",
      "-000044-03-15T00:00:00.000Z",
    ],
  );
  rejects("dateTime", /is not a valid date/, [
    "March 7",
    "2020-03-07",
    "2020-3-7T12:30:00Z",
    "2020-02-30T12:30:00Z",
    "2020-13-01T12:30:00Z",
    "2020-03-07T24:30:00Z",
    "2020-03-07T12:30:00+14:30",
  ]);
  assert.deepEqual(instants("dateTimeStamp", "2020-03-07T12:30:00+02:00"), [
    "2020-03-07T10:30:00.000Z",
  ]);
  rejects("dateTimeStamp", /is not a valid date/, ["2020-03-07T12:30:00"]);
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

test("sh:nodeKind sh:IRI beside sh:node or sh:or rejects a blank node", () => {
  const kinds = parseTurtle(`
    @prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <${EX}> .
    ex:Book a sh:NodeShape ; sh:targetClass ex:BookClass ;
      sh:property [ sh:path ex:author ; sh:node ex:Person ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:publisher ; sh:or ( ex:Press ex:Person ) ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:about ; sh:or ( [ sh:node ex:Person ; sh:nodeKind sh:IRI ] ex:Press ) ] ;
      sh:property [ sh:path ex:reviewer ; sh:node ex:Person ; sh:nodeKind sh:BlankNodeOrIRI ] .
    ex:Person a sh:NodeShape ; sh:targetClass ex:PersonClass .
    ex:Press a sh:NodeShape ; sh:targetClass ex:PressClass .`);
  assert.ok(kinds.ok);
  const { Book } = instantiate(buildModel(kinds.turtle));
  assert.ok(Book);
  const store = data(`
    ex:named ex:author ex:ada ; ex:publisher ex:press ; ex:about ex:ada .
    ex:blank ex:author [ a ex:PersonClass ] ; ex:publisher [ a ex:PressClass ] ;
      ex:about [ a ex:PersonClass ] ; ex:reviewer [ a ex:PersonClass ] .
    ex:ada a ex:PersonClass . ex:press a ex:PressClass .`);
  const book = (node: string) => Book.from(store, EX + node) as any;
  const shapes = (values: any[]) => values.map((each) => each.$shape);

  assert.deepEqual(shapes(book("named").author), ["Person"]);
  assert.deepEqual(shapes(book("named").publisher), ["Press"]);
  assert.deepEqual(shapes(book("named").about), ["Person"]);
  assert.throws(() => book("blank").author, /Book\.author of .*: _:\S+ is not an IRI$/);
  assert.throws(() => book("blank").publisher, /Book\.publisher of .*: _:\S+ is not an IRI$/);
  assert.throws(
    () => book("blank").about,
    /is not an IRI that is a node for Person .*, or a node for Press/,
  );
  assert.deepEqual(shapes(book("blank").reviewer), ["Person"]);
});

test("a value where the shape is not described throws when it is read", () => {
  const undescribed = parseTurtle(`
    @prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <${EX}> .
    ex:Book a sh:NodeShape ; sh:targetClass ex:BookClass ;
      sh:property [ sh:path ex:author ; sh:node ex:PersonShap ] ;
      sh:property [ sh:path ex:about ; sh:or ( ex:Book ex:PersonShap ) ] .`);
  assert.ok(undescribed.ok);
  const { Book } = instantiate(buildModel(undescribed.turtle));
  assert.ok(Book);
  const store = data(`
    ex:b1 a ex:BookClass ; ex:author ex:ada ; ex:about ex:b2, ex:ada .
    ex:b2 a ex:BookClass ; ex:about ex:b1 .`);
  const book = (node: string) => Book.from(store, EX + node) as any;
  const message =
    /<http:\/\/example\.org\/ada> is not .*a node for <http:\/\/example\.org\/PersonShap>, which the shapes file does not describe/;
  assert.throws(() => book("b1").author, message);
  assert.throws(() => book("b1").about, message);
  // Nothing has to be converted, and the other members of a union still work.
  assert.deepEqual(book("b2").author, []);
  assert.deepEqual(
    book("b2").about.map((each: any) => each.$shape),
    ["Book"],
  );
});

test("an RDF list is read in order, duplicates included", () => {
  const store = data(`
    ex:w ex:steps ( "cut" "fold" "cut" ) ; ex:makers ( ex:bo ex:ada ex:bo ) .
    ex:ada ex:name "Ada" . ex:bo ex:name "Bo" .
    ex:bare ex:label "no lists" .
    ex:empty ex:steps () .
    ex:notList ex:steps ex:ada .
    ex:mixed ex:steps ( "cut" 2 ) .
    ex:forked ex:steps [ rdf:first "a", "b" ; rdf:rest rdf:nil ] .`);
  const w = widget(store, "w");
  assert.deepEqual(w.steps, ["cut", "fold", "cut"]);
  assert.deepEqual(
    w.makers.map((maker: any) => maker.fullName),
    ["Bo", "Ada", "Bo"],
  );
  assert.equal(widget(store, "bare").steps, undefined);
  assert.deepEqual(widget(store, "empty").steps, []);
  assert.throws(() => widget(store, "notList").steps, /is not a well-formed RDF list/);
  assert.throws(() => widget(store, "mixed").steps, /is not a literal of datatype/);
  assert.throws(() => widget(store, "forked").steps, /is not a well-formed RDF list/);
});

test("paths yield each reachable node once, and closures terminate on cycles", () => {
  const pathsParsed = parseTurtle(`
    @prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <${EX}> .
    ex:Node a sh:NodeShape ;
      sh:property [ sh:name "next" ; sh:path ex:next ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:name "previous" ; sh:path [ sh:inversePath ex:next ] ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:name "two ahead" ; sh:path ( ex:next ex:next ) ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:name "two back" ; sh:path [ sh:inversePath ( ex:next ex:next ) ] ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:name "neighbours" ; sh:path [ sh:alternativePath ( ex:next [ sh:inversePath ex:next ] ) ] ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:name "self or next" ; sh:path [ sh:zeroOrOnePath ex:next ] ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:name "reachable" ; sh:path [ sh:zeroOrMorePath ex:next ] ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:name "after" ; sh:path [ sh:oneOrMorePath ex:next ] ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:name "labels ahead" ; sh:path ( [ sh:oneOrMorePath ex:next ] ex:label ex:nothing ) ] .`);
  assert.ok(pathsParsed.ok);
  const { Node } = instantiate(buildModel(pathsParsed.turtle));
  assert.ok(Node);
  // a -> b -> c -> d, and a loop e -> f -> e.
  const store = data(`
    ex:a ex:next ex:b . ex:b ex:next ex:c . ex:c ex:next ex:d . ex:b ex:label "B" .
    ex:e ex:next ex:f . ex:f ex:next ex:e .`);
  const from = (node: string, property: string) =>
    ((Node.from(store, EX + node) as any)[property] as string[])
      .map((iri) => iri.slice(EX.length))
      .sort();

  assert.deepEqual(from("b", "next"), ["c"]);
  assert.deepEqual(from("b", "previous"), ["a"]);
  assert.deepEqual(from("a", "twoAhead"), ["c"]);
  assert.deepEqual(from("d", "twoBack"), ["b"]);
  assert.deepEqual(from("b", "neighbours"), ["a", "c"]);
  assert.deepEqual(from("d", "selfOrNext"), ["d"]);
  assert.deepEqual(from("b", "reachable"), ["b", "c", "d"]);
  assert.deepEqual(from("b", "after"), ["c", "d"]);
  assert.deepEqual(from("e", "reachable"), ["e", "f"]);
  assert.deepEqual(from("e", "after"), ["e", "f"]);
  // A literal in the middle of a sequence ends that route.
  assert.deepEqual((Node.from(store, `${EX}a`) as any).labelsAhead, []);
});
