import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Parser, Store } from "n3";
import { buildModel } from "../src/compile/shacl.ts";
import { instantiate, ShapeError } from "../src/runtime.ts";
import { data, EX, parse, shapes } from "./helpers.ts";

const { WidgetShape } = instantiate(
  buildModel(parse(readFileSync(new URL("./fixtures/small.shapes.ttl", import.meta.url), "utf8"))),
);
assert.ok(WidgetShape);

// The generated interfaces are what type these objects in real use.
const widget = (store: Store, node: string) => WidgetShape.from(store, EX + node) as any;

test("a mapped object has what the generated types promise", () => {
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

test("a node is mapped in full, so one it leads to that does not fit fails it", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:part ex:w2 .
    ex:w2 a ex:Widget ; ex:label "Tooth" ; ex:status "draft" ; ex:maker ex:m .
    ex:m a ex:Maker .`);
  const noName =
    /MakerShape\.fullName of <http:\/\/example\.org\/m>: expected exactly 1 value\(s\), found 0/;
  assert.throws(() => WidgetShape.from(store, `${EX}w`), noName);
  assert.throws(() => WidgetShape.all(store), noName);
  // Every property holds its value, so nothing is left to read or to fail.
  const tooth = widget(data(`ex:w2 ex:label "Tooth" ; ex:status "draft" .`), "w2");
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(tooth)))
    assert.equal(descriptor.get, undefined);
});

test("a ShapeError says which node was asked for, and where the value that does not fit is", () => {
  const failure = (turtle: string) => {
    const store = data(`ex:w ex:label "Gear" ; ex:status "final" . ${turtle}`);
    try {
      WidgetShape.from(store, `${EX}w`);
    } catch (error) {
      assert.ok(error instanceof ShapeError);
      const { root, node, shape, path, reason, message } = error;
      return {
        root: root.value,
        node: node.termType === "BlankNode" ? "_:" : node.value,
        shape,
        path,
        reason,
        message,
      };
    }
    assert.fail("mapped");
  };
  assert.deepEqual(failure(`ex:w ex:weight "heavy" .`), {
    root: `${EX}w`,
    node: `${EX}w`,
    shape: "WidgetShape",
    path: ["weight"],
    reason: `"heavy"^^<http://www.w3.org/2001/XMLSchema#string> is not a literal of datatype <http://www.w3.org/2001/XMLSchema#decimal>`,
    message: `WidgetShape.weight of <${EX}w>: "heavy"^^<http://www.w3.org/2001/XMLSchema#string> is not a literal of datatype <http://www.w3.org/2001/XMLSchema#decimal>`,
  });
  // Through a set, then to the third member of a list.
  const tooth = `ex:w ex:part ex:w2 . ex:w2 ex:label "Tooth" ; ex:status "draft"`;
  assert.deepEqual(
    failure(`${tooth} ; ex:makers ( ex:ada ex:ada ex:bo ) . ex:ada ex:name "Ada" .`),
    {
      root: `${EX}w`,
      node: `${EX}bo`,
      shape: "MakerShape",
      path: ["part", "makers", 2, "fullName"],
      reason: "expected exactly 1 value(s), found 0",
      message: `MakerShape.fullName of <${EX}bo>: expected exactly 1 value(s), found 0 (part.makers[2].fullName of <${EX}w>)`,
    },
  );
  // A member of a list, and a property that is not an identifier.
  assert.partialDeepStrictEqual(failure(`ex:w ex:steps ( "cut" 2 ) .`), {
    path: ["steps", 1],
    message: `WidgetShape.steps[1] of <${EX}w>: "2"^^<http://www.w3.org/2001/XMLSchema#integer> is not a literal of datatype <http://www.w3.org/2001/XMLSchema#string>`,
  });
  assert.partialDeepStrictEqual(
    failure(`ex:w ex:maker ex:m . ex:m a ex:Maker ; ex:name "Ada" ; ex:alias 1 .`),
    {
      path: ["maker", "ex:alias"],
      message: `MakerShape["ex:alias"] of <${EX}m>: "1"^^<http://www.w3.org/2001/XMLSchema#integer> is not a literal of datatype <http://www.w3.org/2001/XMLSchema#string> (maker["ex:alias"] of <${EX}w>)`,
    },
  );
  // A path may start with such a property.
  const [ada, bo] = data(`ex:ada ex:knows ex:bo .`)
    .getQuads(null, null, null, null)
    .flatMap((quad) => [quad.subject, quad.object]);
  assert.ok(ada && bo);
  assert.equal(
    new ShapeError(
      ada,
      { node: bo, shape: "MakerShape", path: ["ex:knows", "fullName"], reason: "none" },
      ["fullName"],
    ).message,
    `MakerShape.fullName of <${EX}bo>: none (["ex:knows"].fullName of <${EX}ada>)`,
  );
  // A blank-node shape has no name.
  assert.partialDeepStrictEqual(failure(`ex:w ex:origin [] .`), {
    node: "_:",
    shape: null,
    path: ["origin", "country"],
    reason: "expected exactly 1 value(s), found 0",
  });
});

test("safeFrom and safeAll return a node that does not fit as an error", () => {
  const good = Array.from(
    { length: 99 },
    (_, i) => `ex:w${i} a ex:Widget ; ex:label "W${i}" ; ex:status "final" .`,
  ).join("\n");
  const store = data(`${good} ex:bad a ex:Widget ; ex:label "Bad" .`);

  const fits = WidgetShape.safeFrom(store, `${EX}w7`);
  assert.ok(fits.success);
  assert.equal((fits.value as any).label, "W7");
  const not = WidgetShape.safeFrom(store, `${EX}bad`);
  assert.ok(!not.success);
  assert.equal(not.errors.length, 1);
  assert.ok(not.errors[0] instanceof ShapeError);
  assert.deepEqual(not.errors[0].path, ["status"]);

  assert.throws(() => WidgetShape.all(store), /WidgetShape\.status of <.*bad>/);
  const { values, errors } = WidgetShape.safeAll(store);
  assert.equal(values.length, 99);
  assert.deepEqual(
    errors.map((error) => error.root.value),
    [`${EX}bad`],
  );
  assert.deepEqual(WidgetShape.safeAll(data("")), { values: [], errors: [] });
});

test("safeAll gives each target that leads to a node that does not fit an error of its own", () => {
  // Two widgets by a maker without a name, and a third by another.
  const store = data(`
    ex:a a ex:Widget ; ex:label "A" ; ex:status "final" ; ex:maker ex:anon .
    ex:b a ex:Widget ; ex:label "B" ; ex:status "final" ; ex:part ex:a .
    ex:c a ex:Widget ; ex:label "C" ; ex:status "final" ; ex:maker ex:ada .
    ex:anon a ex:Maker . ex:ada a ex:Maker ; ex:name "Ada" .`);
  const { values, errors } = WidgetShape.safeAll(store);
  assert.deepEqual(
    values.map((each: any) => each.label),
    ["C"],
  );
  assert.deepEqual(
    errors.map(({ root, node, path }) => [root.value, node.value, path]),
    [
      [`${EX}a`, `${EX}anon`, ["maker", "fullName"]],
      [`${EX}b`, `${EX}anon`, ["part", "maker", "fullName"]],
    ],
  );
});

test("an object that leads to a failure is not returned, for whichever root it was read", () => {
  // Mapping ex:a maps its part ex:p, which points back at ex:a, before ex:a fails at its origin.
  const store = data(`
    ex:a a ex:Widget ; ex:label "A" ; ex:status "final" ; ex:part ex:p ; ex:origin [] .
    ex:p a ex:Widget ; ex:label "P" ; ex:status "final" .
    ex:c a ex:Widget ; ex:label "C" ; ex:status "final" .`);
  const { values, errors } = WidgetShape.safeAll(store);
  assert.deepEqual(
    values.map((each: any) => each.label),
    ["C"],
  );
  assert.deepEqual(
    errors.map(({ root, path }) => [root.value, path]),
    [
      [`${EX}a`, ["origin", "country"]],
      [`${EX}p`, ["partOf", "origin", "country"]],
    ],
  );
});

test("a node that cannot be mapped is read once, and fails each root that leads to it", () => {
  // ex:x is a part of two widgets. Its parts-of lead back to them before its steps fail it.
  const store = data(`
    ex:a a ex:Widget ; ex:label "A" ; ex:status "final" ; ex:part ex:x ; ex:maker ex:ada .
    ex:b a ex:Widget ; ex:label "B" ; ex:status "final" ; ex:part ex:x .
    ex:c a ex:Widget ; ex:label "C" ; ex:status "final" ; ex:maker ex:ada .
    ex:d a ex:Widget ; ex:label "D" ; ex:status "final" ; ex:part ex:b .
    ex:x ex:label "X" ; ex:status "final" ; ex:steps ex:none .
    ex:ada a ex:Maker ; ex:name "Ada" .`);
  let labelsOfX = 0;
  const counting = Object.create(store) as Store;
  counting.match = (subject, predicate, ...rest) => {
    if (subject?.value === `${EX}x` && predicate?.value === `${EX}label`) labelsOfX++;
    return store.match(subject, predicate, ...rest);
  };

  const { values, errors } = WidgetShape.safeAll(counting);
  // The widget that shares only the maker is mapped.
  assert.deepEqual(
    values.map((each: any) => [each.label, each.maker.fullName]),
    [["C", "Ada"]],
  );
  assert.deepEqual(errors.map(({ root, node, path }) => [root.value, node.value, path]).sort(), [
    [`${EX}a`, `${EX}x`, ["part", "steps"]],
    [`${EX}b`, `${EX}x`, ["part", "steps"]],
    [`${EX}d`, `${EX}x`, ["part", "part", "steps"]],
  ]);
  assert.equal(labelsOfX, 1);

  // Nothing is kept between calls.
  store.removeQuads(store.getQuads(`${EX}x`, `${EX}steps`, null, null));
  const repaired = WidgetShape.safeAll(store);
  assert.deepEqual(repaired.errors, []);
  assert.deepEqual(repaired.values.map((each: any) => each.label).sort(), ["A", "B", "C", "D"]);
});

test("the depth of the data is not limited by the stack", () => {
  const { Link } = shapes(`
    ex:Link a sh:NodeShape ; sh:targetClass ex:LinkClass ;
      sh:property [ sh:path ex:next ; sh:node ex:Link ] ;
      sh:property [ sh:path ex:label ; sh:datatype xsd:string ; sh:maxCount 1 ] .`);
  assert.ok(Link);
  const length = 5000;
  const chain = Array.from(
    { length },
    (_, i) => `ex:n${i} a ex:LinkClass ; ex:next ex:n${i + 1} .`,
  ).join("\n");

  const { values, errors } = Link.safeAll(data(`${chain} ex:n${length} ex:label "end" .`));
  assert.equal(errors.length, 0);
  assert.equal(values.length, length);
  assert.equal((values[0] as any).next[0], values[1]);

  const broken = Link.safeFrom(data(`${chain} ex:n${length} ex:label 1 .`), `${EX}n0`);
  assert.ok(!broken.success);
  assert.equal(broken.errors[0].node.value, `${EX}n${length}`);
  assert.deepEqual(broken.errors[0].path, [...Array.from({ length }, () => "next"), "label"]);
});

test("an exception that is not about the data is not caught", () => {
  const broken = {
    ...data(""),
    match: () => {
      throw new TypeError("no index");
    },
  } as unknown as Store;
  assert.throws(() => WidgetShape.safeFrom(broken, `${EX}w`), TypeError);
  assert.throws(() => WidgetShape.safeAll(broken), TypeError);
});

test("from maps the node it is given, and all maps each target once", () => {
  const { Thing } = shapes(`
    ex:Thing a sh:NodeShape ; sh:targetClass ex:A, ex:B ; sh:property [ sh:path ex:next ; sh:node ex:Thing ] .`);
  assert.ok(Thing);
  const store = data(
    `ex:both a ex:A, ex:B ; ex:next ex:a . ex:a a ex:A . ex:other a ex:C ; ex:next ex:both .`,
  );
  const nodes = (things: unknown[]) =>
    things.map((thing: any) => thing.$node.value.slice(EX.length)).sort();
  assert.deepEqual(nodes(Thing.all(store)), ["a", "both"]);
  assert.deepEqual(Thing.all(data(`ex:other a ex:C .`)), []);
  // A node need not be a target, and may be given as a term.
  assert.deepEqual(nodes((Thing.from(store, `${EX}other`) as any).next), ["both"]);
  assert.deepEqual(nodes([Thing.from(store, store.getSubjects(null, null, null)[0]!)]), ["both"]);
});

test("a node shared by two objects, or reached again through a cycle, is one object", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:part ex:w2 ; ex:maker ex:m .
    ex:w2 a ex:Widget ; ex:label "Tooth" ; ex:status "draft" ; ex:maker ex:m .
    ex:m a ex:Maker ; ex:name "Ada" .`);
  const w = widget(store, "w");
  assert.equal(w.part[0].partOf[0], w);
  assert.equal(w.part[0].maker, w.maker);
  const [first, second] = WidgetShape.all(store) as any[];
  assert.equal(first.maker, second.maker);
  // Each call makes its own.
  assert.notEqual(widget(store, "w"), w);
});

test("a node that does not fit its shape is not mapped", () => {
  const mapping = (properties: string) => () => widget(data(`ex:w ${properties} .`), "w");
  const fits = `ex:label "Gear" ; ex:status "final"`;
  assert.equal(mapping(fits)().label, "Gear");
  assert.throws(
    mapping(`ex:status "final"`),
    /WidgetShape\.label of <.*w>: expected exactly 1 value\(s\), found 0/,
  );
  assert.throws(mapping(`${fits} ; ex:label "B"`), /expected exactly 1 value\(s\), found 2/);
  assert.throws(mapping(`${fits} ; ex:weight 1.0, 2.0`), /expected at most 1 value\(s\), found 2/);
  assert.throws(mapping(`ex:label 42 ; ex:status "final"`), /is not a literal of datatype/);
  assert.throws(mapping(`ex:label "Gear" ; ex:status "lost"`), /is not one of "draft", "final"/);
  assert.throws(mapping(`${fits} ; ex:weight "heavy"^^xsd:decimal`), /is not a valid number/);
  assert.throws(mapping(`${fits} ; ex:homepage "text"`), ShapeError);
});

test("objects, arrays and language strings cannot be changed, since roots share them", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:maker ex:m ; ex:tag "tandwiel"@nl ; ex:steps ( "cut" ) .
    ex:w2 a ex:Widget ; ex:label "Tooth" ; ex:status "draft" ; ex:maker ex:m .
    ex:m a ex:Maker ; ex:name "Ada" ; ex:alias "A" .`);
  const [first, second] = WidgetShape.all(store) as any[];
  assert.throws(() => (first.maker.fullName = "Bo"), TypeError);
  assert.throws(() => first.maker["ex:alias"].push("B"), TypeError);
  assert.throws(() => first.part.push(second), TypeError);
  assert.throws(() => first.steps.push("fold"), TypeError);
  assert.throws(() => (first.tag[0].value = "wiel"), TypeError);
  assert.throws(() => (first.extra = 1), TypeError);
  assert.deepEqual([second.maker.fullName, second.maker["ex:alias"]], ["Ada", ["A"]]);
});

/** The dataset, and how many times it has been asked for quads. */
function counted(store: Store): { dataset: Store; queries: () => number } {
  let queries = 0;
  const dataset = Object.create(store) as Store;
  dataset.match = (...pattern) => {
    queries++;
    return store.match(...pattern);
  };
  return { dataset, queries: () => queries };
}

test("a mapped object is a snapshot: it does not read the dataset again, or follow its changes", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:part ex:w2 ; ex:maker ex:m .
    ex:w2 a ex:Widget ; ex:label "Tooth" ; ex:status "draft" .
    ex:m a ex:Maker ; ex:name "Ada" .`);
  const { dataset, queries } = counted(store);
  const w = widget(dataset, "w");
  const after = queries();
  assert.ok(after > 0);
  const copy = JSON.parse(JSON.stringify({ ...w }));
  assert.deepEqual([copy.maker.fullName, copy.part[0].label], ["Ada", "Tooth"]);
  assert.equal(queries(), after);

  store.removeQuads(store.getQuads(`${EX}m`, `${EX}name`, null, null));
  store.addQuads(
    new Parser().parse(`<${EX}w> <${EX}label> "Wheel" . <${EX}w> <${EX}part> <${EX}w3> .`),
  );
  assert.deepEqual([w.label, w.maker.fullName, w.part.length], ["Gear", "Ada", 1]);
  // The next call sees the second label.
  assert.throws(
    () => widget(store, "w"),
    /WidgetShape\.label of <.*w>: expected exactly 1 value\(s\), found 2$/,
  );
});

test("in a dense graph each node is read once, also when one of them fails the rest", () => {
  // Every widget is a part of every other.
  const size = 60;
  const names = Array.from({ length: size }, (_, i) => `ex:w${i}`);
  const dense = (extra: string) =>
    data(
      names
        .map(
          (name) =>
            `${name} a ex:Widget ; ex:label "W" ; ex:status "final" ; ex:part ${names.join(", ")} .`,
        )
        .join("\n") + extra,
    );
  const alone = counted(
    data(`ex:w0 a ex:Widget ; ex:label "W" ; ex:status "final" ; ex:part ex:w0 .`),
  );
  WidgetShape.all(alone.dataset);
  const none = counted(data(""));
  WidgetShape.all(none.dataset);
  // Finding the targets costs the same whatever there is to find. The rest read the widget.
  const finding = none.queries();
  const each = alone.queries() - finding;

  const whole = counted(dense(""));
  const mapped = WidgetShape.safeAll(whole.dataset);
  assert.equal(mapped.values.length, size);
  assert.equal((mapped.values[0] as any).part.length, size);
  assert.equal(whole.queries() - finding, size * each);

  const broken = counted(dense(` ex:w${size - 1} ex:weight "heavy" .`));
  const failed = WidgetShape.safeAll(broken.dataset);
  assert.equal(failed.values.length, 0);
  assert.equal(failed.errors.length, size);
  assert.equal(broken.queries() - finding, size * each);
});

test("a failure at the end of many ways through shared nodes is passed on once to each", () => {
  const { N } = shapes(`ex:N a sh:NodeShape ;
    sh:property [ sh:path ex:next ; sh:node ex:N ] , [ sh:path ex:size ; sh:datatype xsd:integer ] .`);
  // Both nodes of a layer lead to both of the next, so the ways to the last double with each layer.
  const layers = 60;
  const triples = Array.from(
    { length: layers },
    (_, i) =>
      `ex:a${i} ex:next ex:a${i + 1} , ex:b${i + 1} . ex:b${i} ex:next ex:a${i + 1} , ex:b${i + 1} .`,
  ).join("\n");
  const result = N!.safeFrom(
    data(`${triples} ex:a${layers} ex:size "big" . ex:b${layers} ex:size "small" .`),
    EX + "a0",
  );
  assert.ok(!result.success);
  assert.deepEqual(
    result.errors.map(({ node, path }) => [node.value, path.length]),
    [
      [`${EX}a${layers}`, layers + 1],
      [`${EX}b${layers}`, layers + 1],
    ],
  );
});

test("properties are the object's own, so a copy has them", () => {
  const w = widget(data(`ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" .`), "w");
  assert.deepEqual(Object.keys(w).slice(0, 4), ["$shape", "$node", "label", "weight"]);
  const copy = { ...w };
  assert.equal(copy.label, "Gear");
  assert.equal(copy.toJSON, undefined);
});

test("JSON holds a nested shape in full, and only names a named node whose shape is being written", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:part ex:w2 ; ex:maker ex:m ;
      ex:origin [ ex:country "NL" ] .
    ex:w2 a ex:Widget ; ex:label "Tooth" ; ex:status "draft" .
    ex:m a ex:Maker ; ex:name "Ada" .`);
  const { dataset, queries } = counted(store);
  const w = widget(dataset, "w");
  const after = queries();
  const json = JSON.parse(JSON.stringify(w));
  assert.equal(queries(), after);
  const named = (name: string) => ({ termType: "NamedNode", value: EX + name });
  assert.partialDeepStrictEqual(json, {
    $shape: "WidgetShape",
    $node: named("w"),
    label: "Gear",
    tag: [],
    partOf: [],
  });
  assert.equal(json.origin.country, "NL");
  assert.equal(json.maker.fullName, "Ada");
  // A part is a widget inside a widget, so its name stands for it.
  assert.deepEqual(json.part, [{ $shape: "WidgetShape", $node: named("w2") }]);
  // Written on its own, it is whole.
  assert.equal(JSON.parse(JSON.stringify(w.part[0])).label, "Tooth");
});

test("JSON writes a blank node in full, and stops where it is being written already", () => {
  const own = widget(
    data(`ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:part _:a .
      _:a a ex:Widget ; ex:label "Loop" ; ex:status "draft" ; ex:part _:a .`),
    "w",
  );
  const loop = JSON.parse(JSON.stringify(own)).part[0];
  assert.equal(loop.label, "Loop");
  const reference = { $shape: "WidgetShape", $node: loop.$node };
  assert.equal(loop.$node.termType, "BlankNode");
  assert.deepEqual(loop.part, [reference]);
  assert.deepEqual(
    loop.partOf.filter((each: any) => each.$node.termType === "BlankNode"),
    [reference],
  );

  const pair = widget(
    data(`ex:w a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:part _:a .
      _:a a ex:Widget ; ex:label "One" ; ex:status "draft" ; ex:part _:b .
      _:b a ex:Widget ; ex:label "Other" ; ex:status "draft" ; ex:part _:a .`),
    "w",
  );
  const one = JSON.parse(JSON.stringify(pair)).part[0];
  assert.deepEqual([one.label, one.part[0].label], ["One", "Other"]);
  assert.deepEqual(one.part[0].part, [{ $shape: "WidgetShape", $node: one.$node }]);
});

test("JSON of books and their authors does not grow with the ways from one to another", () => {
  const { BookShape } = shapes(`
    ex:BookShape a sh:NodeShape ; sh:targetClass ex:Book ;
      sh:property [ sh:path ex:title ; sh:datatype xsd:string ; sh:maxCount 1 ] ;
      sh:property [ sh:path ex:author ; sh:node ex:PersonShape ] .
    ex:PersonShape a sh:NodeShape ;
      sh:property [ sh:path ex:name ; sh:datatype xsd:string ; sh:maxCount 1 ] ;
      sh:property [ sh:path [ sh:inversePath ex:author ] ; sh:name "books" ; sh:node ex:BookShape ] .`);
  assert.ok(BookShape);
  // Five people wrote five books together.
  const five = [0, 1, 2, 3, 4];
  const people = five.map((person) => `ex:p${person}`);
  const books = BookShape.all(
    data(
      five
        .map((book) => `ex:b${book} a ex:Book ; ex:title "Book ${book}" ; ex:author ${people} .`)
        .join("\n") + people.map((person) => `${person} ex:name "Someone" .`).join("\n"),
    ),
  );
  const text = JSON.stringify(books[0]);
  const book = JSON.parse(text);
  assert.deepEqual(
    book.author.map((author: any) => author.name),
    five.map(() => "Someone"),
  );
  // An author's books are named, not written again.
  assert.deepEqual(Object.keys(book.author[0].books[1]), ["$shape", "$node"]);
  assert.ok(text.length < 4_000, `${text.length} characters`);
});

test("a property shape that two shapes share checks its values in whichever is declared first", () => {
  const a = "ex:A a sh:NodeShape ; sh:property ex:Friend .";
  const b = "ex:B a sh:NodeShape ; sh:property ex:Friend .";
  for (const declared of [`${a} ${b}`, `${b} ${a}`]) {
    const { A } = shapes(`
      ${declared} ex:Friend sh:path ex:friend ; sh:node ex:B .`);
    assert.ok(A);
    const [friend] = (A.from(data(`ex:a ex:friend ex:b . ex:b ex:friend ex:b .`), `${EX}a`) as any)
      .friend;
    assert.equal(friend.friend[0], friend);
    // The friend of a friend is a B as well, so it cannot be a literal.
    assert.throws(
      () => A.from(data(`ex:a ex:friend ex:b . ex:b ex:friend "nobody" .`), `${EX}a`),
      /B\.friend of <.*b>: "nobody"\S* is not a node for B \(friend\.friend of <.*a>\)$/,
      declared,
    );
  }
});

test("a value described by nested properties is an object with those properties", () => {
  const { OrderShape } = shapes(`
    ex:OrderShape a sh:NodeShape ;
      sh:property [ sh:path ex:address ; sh:maxCount 1 ;
        sh:property [ sh:path ex:city ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] ;
        sh:property [ sh:path ex:line ; sh:datatype xsd:string ] ] .`);
  assert.ok(OrderShape);
  const order = (turtle: string, node: string) => OrderShape.from(data(turtle), EX + node) as any;

  const { address } = order(
    `ex:o ex:address [ ex:city "Delft" ; ex:line "Oude Delft 1", "NL" ] .`,
    "o",
  );
  assert.deepEqual(
    [address.$shape, address.city, [...address.line].sort()],
    [null, "Delft", ["NL", "Oude Delft 1"]],
  );
  assert.equal(order(`ex:o ex:other "x" .`, "o").address, undefined);
  assert.throws(
    () => order(`ex:o ex:address ex:a . ex:a ex:line "NL" .`, "o"),
    (error: ShapeError) => {
      assert.deepEqual(
        [error.shape, error.node.value, error.path],
        [null, `${EX}a`, ["address", "city"]],
      );
      return true;
    },
  );
  assert.throws(
    () => order(`ex:o ex:address "Delft" .`, "o"),
    /OrderShape\.address of <.*o>: "Delft"\S* is not a node for an anonymous shape/,
  );
});

test("a literal must have the lexical form of its datatype", () => {
  const { Reading } = shapes(`
    ex:Reading a sh:NodeShape ;
      sh:property [ sh:path ex:integer ; sh:datatype xsd:integer ] ;
      sh:property [ sh:path ex:decimal ; sh:datatype xsd:decimal ] ;
      sh:property [ sh:path ex:double ; sh:datatype xsd:double ] ;
      sh:property [ sh:path ex:dateTime ; sh:datatype xsd:dateTime ] ;
      sh:property [ sh:path ex:dateTimeStamp ; sh:datatype xsd:dateTimeStamp ] .`);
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

test("a number in sh:in is matched as the term it is written as, and returned as its value", () => {
  const { Gauge } = shapes(`
    ex:Gauge a sh:NodeShape ;
      sh:property [ sh:path ex:limit ; sh:in ( "INF"^^xsd:double "-INF"^^xsd:double "NaN"^^xsd:double "1e999"^^xsd:double 0 ) ] .`);
  assert.ok(Gauge);
  const limits = (values: string) =>
    (Gauge.from(data(`ex:g ex:limit ${values} .`), `${EX}g`) as any).limit;
  assert.deepEqual(
    limits(`"INF"^^xsd:double, "-INF"^^xsd:double, "NaN"^^xsd:double, "1e999"^^xsd:double, 0`),
    [...[Infinity, -Infinity, NaN, Infinity, 0]],
  );
  // The same number written another way is another term.
  assert.throws(() => limits(`"0"^^xsd:double`), /is not one of/);
});

test("a boolean in sh:in is returned as its value, and one that is not valid matches nothing", () => {
  const { Switch } = shapes(`
    ex:Switch a sh:NodeShape ;
      sh:property [ sh:path ex:on ; sh:in ( true "0"^^xsd:boolean "1"^^xsd:boolean "yes"^^xsd:boolean ) ] .`);
  assert.ok(Switch);
  const on = (values: string) => (Switch.from(data(`ex:s ex:on ${values} .`), `${EX}s`) as any).on;
  assert.deepEqual(on(`true, "0"^^xsd:boolean, "1"^^xsd:boolean`), [true, false, true]);
  // It is in the list, so it is the list's type that has to allow for it having no value.
  assert.throws(
    () => on(`"yes"^^xsd:boolean`),
    /Switch\.on of <.*s>: "yes"\S* is not a valid boolean$/,
  );
  assert.throws(() => on(`false`), /is not one of/);
});

test("union members that are shapes are told apart by target class", () => {
  const { Shelf } = shapes(`
    ex:Shelf a sh:NodeShape ; sh:property [ sh:path ex:holds ; sh:or ( ex:Book ex:Box ) ] .
    ex:Book a sh:NodeShape ; sh:targetClass ex:BookClass .
    ex:Box a sh:NodeShape ; sh:targetClass ex:BoxClass .`);
  assert.ok(Shelf);
  const store = data(`
    ex:shelf ex:holds ex:b1, ex:x1 . ex:b1 a ex:BookClass . ex:x1 a ex:BoxClass .
    ex:odd ex:holds ex:untyped .`);
  const held = (Shelf.from(store, `${EX}shelf`) as any).holds.map((each: any) => each.$shape);
  assert.deepEqual(held.sort(), ["Book", "Box"]);
  assert.throws(
    () => (Shelf.from(store, `${EX}odd`) as any).holds,
    /<.*untyped> is not any of Book, Box, and has no type$/,
  );
});

test("a named union maps a node as the member that claims it, and loads its own targets", () => {
  const { Reading, Book, Shelf } = shapes(`
    ex:Reading a sh:NodeShape ; sh:targetClass ex:Read ; sh:or ( ex:Book ex:Part ) .
    ex:Part a sh:NodeShape ; sh:xone ( ex:Chapter ex:Page ) .
    ex:Book a sh:NodeShape ; sh:targetClass ex:BookClass ; sh:property [ sh:path ex:title ; sh:maxCount 1 ; sh:datatype xsd:string ] .
    ex:Chapter a sh:NodeShape ; sh:targetClass ex:ChapterClass ; sh:property [ sh:path ex:in ; sh:node ex:Reading ; sh:maxCount 1 ] .
    ex:Page a sh:NodeShape ; sh:targetClass ex:PageClass .
    ex:Shelf a sh:NodeShape ; sh:property [ sh:path ex:first ; sh:node ex:Reading ; sh:maxCount 1 ] , [ sh:path ex:book ; sh:node ex:Book ; sh:maxCount 1 ] ,
      [ sh:path ex:list ; sh:maxCount 1 ; sh:property [ sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ; sh:or ( ex:Reading ex:Note ) ] ] .
    ex:Note a sh:NodeShape ; sh:targetClass ex:NoteClass .`);
  assert.ok(Reading && Book && Shelf);
  const store = data(`
    ex:b a ex:BookClass, ex:Read ; ex:title "B" . ex:unread a ex:BookClass ; ex:title "U" .
    ex:c a ex:ChapterClass, ex:Read ; ex:in ex:unread . ex:p a ex:PageClass . ex:n a ex:NoteClass .
    ex:shelf ex:first ex:b ; ex:book ex:b ; ex:list ( ex:c ex:n ex:p ex:b ) .
    ex:odd a ex:Read ; ex:in ex:b . ex:twice a ex:BookClass, ex:Read ; ex:title "1", "2" .
    ex:into a ex:ChapterClass ; ex:in ex:odd .`);

  // The object is the member's own, whichever way it is come to.
  const shelf = Shelf.from(store, `${EX}shelf`) as any;
  assert.equal(shelf.first, shelf.book);
  assert.equal(shelf.first.$shape, "Book");
  assert.deepEqual(
    shelf.list.map((each: any) => each.$shape),
    ["Chapter", "Note", "Page", "Book"],
  );
  assert.equal((Reading.from(store, `${EX}c`) as any).in.title, "U");

  // Its targets are its own. A node that is given need not be one, and has to be some member.
  const { values, errors } = Reading.safeAll(store) as any;
  assert.deepEqual(values.map((each: any) => each.$node.value.slice(EX.length)).sort(), ["b", "c"]);
  assert.deepEqual(
    errors
      .map(({ root, node, shape, path }: ShapeError) => [root.value, node.value, shape, path])
      .sort(),
    [
      [`${EX}odd`, `${EX}odd`, "Reading", []],
      [`${EX}twice`, `${EX}twice`, "Book", ["title"]],
    ],
  );
  assert.equal((Reading.from(store, `${EX}p`) as any).$shape, "Page");
  assert.throws(() => Reading.all(store), ShapeError);
  assert.throws(
    () => Reading.from(store, `${EX}odd`),
    /^ShapeError: Reading of <.*odd>: <.*odd> is not any of Book, Part, and its type is <.*Read>$/,
  );
  assert.throws(
    () => Reading.from(store, `${EX}into`),
    /^ShapeError: Chapter\.in of <.*into>: <.*odd> is not any of Book, Part, and its type is /,
  );
  assert.deepEqual([Reading.name, Reading.targetClasses], ["Reading", [`${EX}Read`]]);
});

test("terms that differ only in direction, or in the parts of a triple, are different terms", () => {
  const { S, T } = shapes(`
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:label ; sh:maxCount 1 ] .
    ex:T a sh:NodeShape ; sh:property [ sh:path ex:label ; sh:in ( "a"@en--ltr "b"@en ) ] .`);
  const label = (shape: typeof S, values: string) =>
    shape!.safeFrom(data(`ex:x ex:label ${values} .`), EX + "x") as any;
  const tooMany = "expected at most 1 value(s), found 2";
  for (const two of [
    `"a"@en--ltr , "a"@en--rtl`,
    `"a"@en--ltr , "a"@en`,
    `<<( ex:a ex:b ex:c )>> , <<( ex:a ex:b ex:d )>>`,
    `<<( ex:a ex:b "1" )>> , <<( ex:a ex:b 1 )>>`,
  ])
    assert.equal(label(S, two).errors?.[0].reason, tooMany, two);
  assert.ok(label(S, `<<( ex:a ex:b ex:c )>> , <<( ex:a ex:b ex:c )>>`).success);

  assert.ok(label(T, `"a"@en--ltr`).success);
  assert.ok(label(T, `"b"@en`).success);
  for (const other of [`"a"@en--rtl`, `"a"@en`, `"b"@en--ltr`])
    assert.ok(!label(T, other).success, other);
  assert.match(
    label(T, `<<( ex:a ex:b "c" )>>`).errors[0].reason,
    /^<<\( <http:\/\/example.org\/a> /,
  );
});

test("a union takes the member with the closest claim to a value, wherever it is written", () => {
  const list = `[ sh:property [ sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ; sh:datatype xsd:string ] ]`;
  const term = `[ sh:minLength 3 ]`;
  const iri = `[ sh:nodeKind sh:IRI ]`;
  const { Shelf } = shapes(`
    ex:Shelf a sh:NodeShape ;
      sh:property [ sh:path ex:termFirst ; sh:or ( ${term} ex:Book ) ] , [ sh:path ex:termLast ; sh:or ( ex:Book ${term} ) ] ;
      sh:property [ sh:path ex:iriFirst ; sh:or ( ${iri} ex:Book ) ] , [ sh:path ex:iriLast ; sh:or ( ex:Book ${iri} ) ] ;
      sh:property [ sh:path ex:noteFirst ; sh:or ( ex:Note ex:Book ) ] , [ sh:path ex:noteLast ; sh:or ( ex:Book ex:Note ) ] ;
      sh:property [ sh:path ex:any ; sh:or ( ${term} ex:Note ${iri} ${list} [ sh:datatype xsd:string ] ex:Book ) ] .
    ex:Book a sh:NodeShape ; sh:targetClass ex:BookClass ; sh:property [ sh:path ex:title ; sh:datatype xsd:string ; sh:maxCount 1 ] .
    ex:Note a sh:NodeShape ; sh:property [ sh:path ex:text ; sh:datatype xsd:string ; sh:maxCount 1 ] .`);
  assert.ok(Shelf);
  const store = data(`
    ex:shelf ex:termFirst ex:book ; ex:termLast ex:book ; ex:iriFirst ex:book ; ex:iriLast ex:book ;
      ex:noteFirst ex:book ; ex:noteLast ex:book .
    ex:mixed ex:any ex:book, ex:plain, [ ex:text "note" ], "abc", 5, ( "a" "b" ), () .
    ex:book a ex:BookClass ; ex:title "Title" .
    ex:broken ex:termLast ex:twice . ex:twice a ex:BookClass ; ex:title "One", "Two" .`);

  // A book is a Book beside each member that would take any node.
  const shelf = Shelf.from(store, `${EX}shelf`) as any;
  for (const property of ["termFirst", "termLast", "iriFirst", "iriLast", "noteFirst", "noteLast"])
    assert.deepEqual(
      shelf[property].map((each: any) => each.$shape),
      ["Book"],
      property,
    );

  // Then a list, an IRI, a node and a term, in that order.
  const what = (value: any) =>
    Array.isArray(value)
      ? value
      : (value.$shape ?? (value.termType ? `${value.termType} ${value.value}` : value));
  const any = (Shelf.from(store, `${EX}mixed`) as any).any.map(what);
  assert.deepEqual(
    new Set(any),
    new Set(["Book", `${EX}plain`, "Note", "abc", "Literal 5", ["a", "b"], []]),
  );

  // The choice stands: a book that does not fit is not taken as a term instead.
  const broken = Shelf.safeFrom(store, `${EX}broken`);
  assert.ok(!broken.success);
  assert.deepEqual(
    [broken.errors[0].shape, broken.errors[0].path],
    ["Book", ["termLast", "title"]],
  );
});

test("an instance of a subclass is a target, and in a union the shape of its own class comes first", () => {
  const { Part, Gear, Box } = shapes(`
    ex:Part a sh:NodeShape ; sh:targetClass ex:PartClass .
    ex:Gear a sh:NodeShape ; sh:targetClass ex:GearClass .
    ex:Box a sh:NodeShape ;
      sh:property [ sh:path ex:holds ; sh:or ( ex:Part ex:Gear ) ; sh:maxCount 1 ] ;
      sh:property [ sh:path ex:keeps ; sh:xone ( ex:Gear ex:Part ) ; sh:maxCount 1 ] .`);
  assert.ok(Part && Gear && Box);
  const classes = `
    ex:GearClass rdfs:subClassOf ex:PartClass . ex:SprocketClass rdfs:subClassOf ex:GearClass .
    # A class above itself, and two above each other.
    ex:PartClass rdfs:subClassOf ex:PartClass .
    ex:Loop rdfs:subClassOf ex:Pool . ex:Pool rdfs:subClassOf ex:Loop .
    ex:part a ex:PartClass . ex:gear a ex:GearClass . ex:sprocket a ex:SprocketClass .
    ex:both a ex:GearClass, ex:PartClass . ex:loop a ex:Loop . ex:other a ex:Other .`;
  const store = data(classes);
  const names = (nodes: any[]) => nodes.map((each) => each.$node.value.slice(EX.length)).sort();

  // Each once, though ex:both is found by two classes.
  assert.deepEqual(names(Part.all(store)), ["both", "gear", "part", "sprocket"]);
  assert.deepEqual(names(Gear.all(store)), ["both", "gear", "sprocket"]);

  const chosen = (node: string) => {
    const box = Box.from(
      new Store([
        ...store,
        ...new Parser().parse(
          `<${EX}b> <${EX}holds> <${EX}${node}> ; <${EX}keeps> <${EX}${node}> .`,
        ),
      ]),
      `${EX}b`,
    ) as any;
    return [box.holds.$shape, box.keeps.$shape];
  };
  // Its own class counts for more than a class above it, in either order.
  assert.deepEqual(chosen("gear"), ["Gear", "Gear"]);
  assert.deepEqual(chosen("part"), ["Part", "Part"]);
  // With as close a claim on both sides, the member written first is taken.
  assert.deepEqual(chosen("both"), ["Part", "Gear"]);
  assert.deepEqual(chosen("sprocket"), ["Part", "Gear"]);
  // A type that is a literal spelling the class is not the class. all() agrees.
  store.addQuads(
    new Parser().parse(
      `<${EX}spelt> a "${EX}GearClass", "${EX}Sub" . <${EX}Sub> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}GearClass> .`,
    ),
  );
  assert.deepEqual(names(Gear.all(store)), ["both", "gear", "sprocket"]);
  for (const node of ["other", "loop", "spelt"])
    assert.throws(
      () => chosen(node),
      /Box\.holds of <.*b>: <.*> is not any of Part, Gear, and its type is /,
    );
});

test("sh:nodeKind alone gives the term: an IRI as a string, a blank node or literal as it is", () => {
  const kinds = [
    "IRI",
    "BlankNode",
    "Literal",
    "BlankNodeOrIRI",
    "IRIOrLiteral",
    "BlankNodeOrLiteral",
  ];
  const { Thing } = shapes(`
    ex:Thing a sh:NodeShape ;
      sh:property ${kinds.map((kind) => `[ sh:path ex:${kind} ; sh:name "${kind.toLowerCase()}" ; sh:maxCount 1 ; sh:nodeKind sh:${kind} ]`)} .`);
  assert.ok(Thing);
  /** What each kind of property makes of a term, or that it does not take it. */
  const read = (term: string) =>
    kinds.map((kind) => {
      const result = Thing.safeFrom(data(`ex:t ex:${kind} ${term} .`), `${EX}t`) as any;
      if (!result.success) return result.errors[0].reason.replace(/^.* is not /, "not ");
      const value = result.value[kind.toLowerCase()];
      return typeof value === "string" ? value : value.termType;
    });
  assert.deepEqual(read("ex:a"), [
    `${EX}a`,
    "not a blank node",
    "not a literal",
    `${EX}a`,
    `${EX}a`,
    "not a blank node or a literal",
  ]);
  assert.deepEqual(read("[]"), [
    "not an IRI",
    "BlankNode",
    "not a literal",
    "BlankNode",
    "not an IRI or a literal",
    "BlankNode",
  ]);
  assert.deepEqual(read('"a"'), [
    "not an IRI",
    "not a blank node",
    "Literal",
    "not an IRI or a blank node",
    "Literal",
    "Literal",
  ]);
});

test("a value of a class with no one shape is the node: an IRI as a string, a blank node as it is", () => {
  const { Thing } = shapes(`
    ex:Thing a sh:NodeShape ;
      sh:property [ sh:path ex:owner ; sh:class ex:Agent ; sh:maxCount 1 ] ;
      sh:property [ sh:path ex:named ; sh:class ex:Agent ; sh:nodeKind sh:IRI ; sh:maxCount 1 ] ;
      sh:property [ sh:path ex:nothing ; sh:class ex:Agent ; sh:nodeKind sh:Literal ; sh:maxCount 1 ] .`);
  assert.ok(Thing);
  const thing = (turtle: string) => Thing.from(data(`ex:t ${turtle} .`), `${EX}t`) as any;

  const ada = ". ex:ada a ex:Agent";
  assert.equal(thing(`ex:owner ex:ada ${ada}`).owner, `${EX}ada`);
  assert.equal(thing(`ex:owner [ a ex:Agent ]`).owner.termType, "BlankNode");
  // No shape says what an instance is, and it has to be one all the same.
  for (const value of ["ex:ada", "[]", `"Ada"`, "[ a ex:Other ]"])
    assert.throws(
      () => thing(`ex:owner ${value}`),
      /Thing\.owner of <.*t>: \S+ is not an instance of <.*Agent>/,
      value,
    );
  assert.equal(thing(`ex:named ex:ada ${ada}`).named, `${EX}ada`);
  assert.throws(
    () => thing(`ex:named [ a ex:Agent ]`),
    /Thing\.named of <.*t>: _:\S+ is not an IRI$/,
  );
  // An instance is a node and never a literal, so nothing fits both.
  assert.throws(() => thing(`ex:nothing "Ada"`), /is not an instance of <.*Agent>$/);
  assert.throws(
    () => thing(`ex:nothing ex:ada ${ada}`),
    /is not any kind of term the shape allows, which is none$/,
  );
});

test("sh:nodeKind beside sh:node or sh:or rejects a term of another kind", () => {
  const { Book } = shapes(`
    ex:Book a sh:NodeShape ; sh:targetClass ex:BookClass ;
      sh:property [ sh:path ex:author ; sh:node ex:Person ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:publisher ; sh:or ( ex:Press ex:Person ) ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:about ; sh:or ( [ sh:node ex:Person ; sh:nodeKind sh:IRI ] ex:Press ) ] ;
      sh:property [ sh:path ex:reviewer ; sh:node ex:Person ; sh:nodeKind sh:BlankNodeOrIRI ] ;
      sh:property [ sh:path ex:ghost ; sh:node ex:Person ; sh:nodeKind sh:BlankNode ] .
    ex:Person a sh:NodeShape ; sh:targetClass ex:PersonClass .
    ex:Press a sh:NodeShape ; sh:targetClass ex:PressClass .`);
  assert.ok(Book);
  const store = data(`
    ex:named ex:author ex:ada ; ex:publisher ex:press ; ex:about ex:ada .
    ex:blankAuthor ex:author [ a ex:PersonClass ] .
    ex:blankPublisher ex:publisher [ a ex:PressClass ] .
    ex:blankAbout ex:about [ a ex:PersonClass ] .
    ex:blankReviewer ex:reviewer [ a ex:PersonClass ] ; ex:ghost [ a ex:PersonClass ] .
    ex:namedGhost ex:ghost ex:ada .
    ex:ada a ex:PersonClass . ex:press a ex:PressClass .`);
  const book = (node: string) => Book.from(store, EX + node) as any;
  const shapeNames = (values: any[]) => values.map((each) => each.$shape);

  assert.deepEqual(shapeNames(book("named").author), ["Person"]);
  assert.deepEqual(shapeNames(book("named").publisher), ["Press"]);
  assert.deepEqual(shapeNames(book("named").about), ["Person"]);
  assert.throws(() => book("blankAuthor"), /Book\.author of .*: _:\S+ is not an IRI$/);
  assert.throws(() => book("blankPublisher"), /Book\.publisher of .*: _:\S+ is not an IRI$/);
  assert.throws(
    () => book("blankAbout"),
    /is not any of an IRI that is a node for Person .*, Press, and its type is <.*PersonClass>$/,
  );
  assert.deepEqual(shapeNames(book("blankReviewer").reviewer), ["Person"]);
  assert.deepEqual(shapeNames(book("blankReviewer").ghost), ["Person"]);
  assert.throws(() => book("namedGhost"), /Book\.ghost of .*: <.*ada> is not a blank node$/);
});

test("a value where the shape is not described fails the mapping", () => {
  const { Book } = shapes(`
    ex:Book a sh:NodeShape ; sh:targetClass ex:BookClass ;
      sh:property [ sh:path ex:author ; sh:node ex:PersonShap ] ;
      sh:property [ sh:path ex:about ; sh:or ( ex:Book ex:PersonShap ) ] .`);
  assert.ok(Book);
  const store = data(`
    ex:b1 a ex:BookClass ; ex:author ex:ada .
    ex:b2 a ex:BookClass ; ex:about ex:b3 .
    ex:b3 a ex:BookClass ; ex:about ex:b2, ex:ada .`);
  const book = (node: string) => Book.from(store, EX + node) as any;
  const message =
    /<http:\/\/example\.org\/ada> is not .*a node for <http:\/\/example\.org\/PersonShap>, which the shapes file does not describe/;
  assert.throws(() => book("b1"), message);
  assert.throws(() => book("b3"), message);
  // Nothing has to be converted, and the other members of a union still work.
  const fits = data(`ex:b2 a ex:BookClass ; ex:about ex:b3 . ex:b3 a ex:BookClass .`);
  assert.deepEqual((Book.from(fits, `${EX}b2`) as any).author, []);
  assert.deepEqual(
    (Book.from(fits, `${EX}b2`) as any).about.map((each: any) => each.$shape),
    ["Book"],
  );
});

test("an RDF list is read in order, duplicates included", () => {
  const withLists = (lists: string) =>
    widget(
      data(
        `ex:w ex:label "Gear" ; ex:status "final" ${lists} . ex:ada ex:name "Ada" . ex:bo ex:name "Bo" .`,
      ),
      "w",
    );
  const w = withLists(`; ex:steps ( "cut" "fold" "cut" ) ; ex:makers ( ex:bo ex:ada ex:bo )`);
  assert.deepEqual(w.steps, ["cut", "fold", "cut"]);
  assert.deepEqual(
    w.makers.map((maker: any) => maker.fullName),
    ["Bo", "Ada", "Bo"],
  );
  assert.equal(w.makers[0], w.makers[2]);
  assert.equal(withLists("").steps, undefined);
  assert.deepEqual(withLists(`; ex:steps ()`).steps, []);
  assert.throws(() => withLists(`; ex:steps ex:ada`), /is not a well-formed RDF list/);
  assert.throws(() => withLists(`; ex:steps ( "cut" 2 )`), /is not a literal of datatype/);
  assert.throws(
    () => withLists(`; ex:steps [ rdf:first "a", "b" ; rdf:rest rdf:nil ]`),
    /is not a well-formed RDF list/,
  );
});

test("counts on the members of a list count its distinct terms", () => {
  const members = "sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first )";
  const { TeamShape } = shapes(`
    ex:TeamShape a sh:NodeShape ;
      sh:property [ sh:path ex:lead ; sh:maxCount 1 ; sh:property [ ${members} ; sh:nodeKind sh:IRI ; sh:maxCount 1 ] ] ;
      sh:property [ sh:path ex:pair ; sh:maxCount 1 ; sh:property [ ${members} ; sh:nodeKind sh:IRI ; sh:minCount 2 ] ] ;
      sh:property [ sh:path ex:score ; sh:maxCount 1 ;
        sh:property [ ${members} ; sh:datatype xsd:decimal ; sh:minCount 2 ; sh:maxCount 3 ] ] .`);
  assert.ok(TeamShape);
  const team = (turtle: string) => TeamShape.from(data(`ex:t ${turtle} .`), `${EX}t`) as any;

  // A member that is repeated is one value node, and both entries are returned.
  assert.deepEqual(team(`ex:lead ( ex:ada ex:ada )`).lead, [`${EX}ada`, `${EX}ada`]);
  assert.throws(
    () => team(`ex:lead ( ex:ada ex:bo )`),
    /TeamShape\.lead of <.*t>: expected at most 1 distinct list member\(s\), found 2$/,
  );
  assert.throws(
    () => team(`ex:pair ( ex:ada ex:ada )`),
    /TeamShape\.pair of <.*t>: expected at least 2 distinct list member\(s\), found 1$/,
  );
  // No list is not an empty list: only the property's own counts apply to it.
  assert.equal(team(`ex:lead ( ex:ada )`).pair, undefined);
  assert.throws(
    () => team(`ex:pair ()`),
    /expected at least 2 distinct list member\(s\), found 0$/,
  );
  assert.deepEqual(team(`ex:lead ()`).lead, []);

  // Terms are counted, not the values they become.
  assert.deepEqual(team(`ex:score ( 1.0 1.00 )`).score, [1, 1]);
  assert.throws(
    () => team(`ex:score ( 1.0 2.0 3.0 4.0 )`),
    /expected 2 to 3 distinct list members, found 4$/,
  );
  // The count comes first, so a member that would not convert is not reached.
  assert.throws(() => team(`ex:pair ( "ada" )`), /found 1$/);
  assert.throws(
    () => team(`ex:pair ( "ada" ex:bo )`),
    /TeamShape\.pair\[0\] of <.*t>: .* is not an IRI/,
  );
});

test("paths yield each reachable node once, and closures terminate on cycles", () => {
  const { Node } = shapes(`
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

test("sh:class on a shape is checked of every node it describes, and of the one that is given", () => {
  const { Book, Person } = shapes(`
    ex:Book a sh:NodeShape ; sh:class ex:BookClass ; sh:property [ sh:path ex:author ; sh:node ex:Person ] ;
      sh:property [ sh:path ex:cover ; sh:node [ sh:class ex:Image ; sh:property [ sh:path ex:width ] ] ] .
    ex:Person a sh:NodeShape ; sh:class ex:PersonClass, ex:Agent ; sh:property [ sh:path ex:name ; sh:minCount 1 ] .`);
  assert.ok(Book && Person);
  const store = data(`
    ex:book a ex:BookClass ; ex:author ex:ada ; ex:cover [ a ex:Image ] .
    ex:ada a ex:PersonClass, ex:Agent ; ex:name "Ada" .
    ex:byNobody a ex:BookClass ; ex:author ex:nobody .
    ex:plain a ex:BookClass ; ex:cover [ ex:width 3 ] .
    # One class of the two. Then both, by one class that is below them.
    ex:half a ex:PersonClass ; ex:name "Half" .
    ex:poet a ex:Poet ; ex:name "Poet" . ex:Poet rdfs:subClassOf ex:Writer . ex:Writer rdfs:subClassOf ex:PersonClass, ex:Agent .
    ex:press a ex:Press .`);
  const failure = (shape: typeof Book, node: string) => {
    const result = shape.safeFrom(store, EX + node);
    assert.ok(!result.success, node);
    const { path, message } = result.errors[0];
    return [path, message];
  };

  assert.equal((Book.from(store, `${EX}book`) as any).author[0].name[0].value, "Ada");
  assert.ok(Person.safeFrom(store, `${EX}poet`).success);
  assert.deepEqual(failure(Book, "press"), [
    [],
    `Book of <${EX}press>: <${EX}press> is not an instance of <${EX}BookClass>, and its type is <${EX}Press>`,
  ]);
  // One that nothing is said of is told by its class, before the name it does not have.
  assert.deepEqual(failure(Book, "byNobody"), [
    ["author"],
    `Person of <${EX}nobody>: <${EX}nobody> is not an instance of <${EX}PersonClass> and <${EX}Agent>, and has no type (author of <${EX}byNobody>)`,
  ]);
  assert.match(
    String(failure(Book, "plain")[1]),
    /^\(anonymous shape\) of _:\S+: .* <.*Image>, and has no type /,
  );
  assert.deepEqual(failure(Person, "half"), [
    [],
    `Person of <${EX}half>: <${EX}half> is not an instance of <${EX}Agent>, and its type is <${EX}PersonClass>`,
  ]);
});

test("a union is chosen from by sh:class, and by target class where a shape has none", () => {
  const { Any, Either } = shapes(`
    ex:Any a sh:NodeShape ; sh:targetClass ex:Thing ; sh:class ex:Thing ; sh:or ( ex:Both ex:One ex:Loaded ) .
    # Loads one class and describes another, so the target plays no part.
    ex:One a sh:NodeShape ; sh:targetClass ex:Loads ; sh:class ex:A .
    ex:Both a sh:NodeShape ; sh:class ex:A, ex:B .
    ex:Loaded a sh:NodeShape ; sh:targetClass ex:C, ex:D .
    ex:Either a sh:NodeShape ; sh:property [ sh:path ex:is ; sh:maxCount 1 ; sh:or ( [ sh:nodeKind sh:IRI ] [ sh:class ex:E ] ex:One ) ] .`);
  assert.ok(Any && Either);
  const store = data(`
    ex:a a ex:Thing, ex:A . ex:ab a ex:Thing, ex:A, ex:B . ex:d a ex:Thing, ex:D .
    ex:sub a ex:Thing, ex:AB . ex:AB rdfs:subClassOf ex:A, ex:B .
    ex:b a ex:Thing, ex:B . ex:loads a ex:Thing, ex:Loads . ex:noThing a ex:A .
    ex:x ex:is ex:a . ex:y ex:is ex:e . ex:e a ex:E, ex:A . ex:z ex:is ex:other .`);
  const { values, errors } = Any.safeAll(store) as any;
  assert.deepEqual(
    Object.fromEntries(values.map((each: any) => [each.$node.value.slice(EX.length), each.$shape])),
    { a: "One", ab: "Both", d: "Loaded", sub: "Both" },
  );
  assert.deepEqual(errors.map((each: ShapeError) => each.root.value.slice(EX.length)).sort(), [
    "b",
    "loads",
  ]);
  // The class on the union itself is asked for too.
  assert.throws(
    () => Any.from(store, `${EX}noThing`),
    /^ShapeError: Any of <.*noThing>: <.*noThing> is not an instance of <.*Thing>, and its type is <.*A>$/,
  );
  const is = (node: string) => (Either.from(store, EX + node) as any).is;
  assert.equal(is("x").$shape, "One");
  // An instance is a closer claim than an IRI, and of two as close the first is taken.
  assert.deepEqual([is("y"), is("z")], [`${EX}e`, `${EX}other`]);
});

/** The errors of a failed mapping, by the way to each. */
const failures = (result: ReturnType<typeof WidgetShape.safeFrom>) => {
  assert.ok(!result.success);
  return result.errors.map(({ path, node }) => [
    path.join("."),
    node.termType === "BlankNode" ? "_:" : node.value.slice(EX.length),
  ]);
};

test("every value that does not fit has an error, the nearest to the root first", () => {
  const store = data(`
    # Its weight is two values where one may be, and one of them is wrong as well.
    ex:w a ex:Widget ; ex:status "lost" ; ex:weight "heavy", 2.5 ; ex:part ex:p ; ex:maker ex:anon ; ex:steps ( "cut" 2 "fold" 3 ) .
    ex:p a ex:Widget ; ex:label "P" ; ex:status "lost" ; ex:maker ex:anon ; ex:origin [] ; ex:part ex:q .
    ex:q a ex:Widget ; ex:label "Q" ; ex:status "final" ; ex:maker ex:press ; ex:steps ex:notAList .
    ex:anon a ex:Maker . ex:press a ex:Press ; ex:alias 1 .`);
  const result = WidgetShape.safeFrom(store, `${EX}w`);
  assert.deepEqual(failures(result), [
    ["label", "w"],
    ["weight", "w"],
    ["weight", "w"],
    ["status", "w"],
    ["steps.1", "w"],
    ["steps.3", "w"],
    // It is the maker of the part too, and is told of once, by the first way to it.
    ["maker.fullName", "anon"],
    ["part.status", "p"],
    ["part.part.maker", "q"],
    ["part.part.steps", "q"],
    ["part.origin.country", "_:"],
  ]);
  // What throws is the first of them.
  assert.ok(!result.success);
  const { message } = result.errors[0];
  assert.throws(() => WidgetShape.from(store, `${EX}w`), { message });
  const all = WidgetShape.safeAll(store);
  assert.throws(() => WidgetShape.all(store), { message: all.errors[0]?.message });
});

test("a value that is not what it should be has one error, and is not read further", () => {
  const { S } = shapes(`
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:is ; sh:or ( ex:A ex:B ) ] , [ sh:path ex:a ; sh:node ex:A ] .
    ex:A a sh:NodeShape ; sh:class ex:AClass ; sh:property [ sh:path ex:one ; sh:minCount 1 ] , [ sh:path ex:two ; sh:minCount 1 ] .
    ex:B a sh:NodeShape ; sh:class ex:BClass .`);
  assert.ok(S);
  const store = data(`ex:s ex:is ex:x, "text" ; ex:a ex:x, ex:y . ex:y a ex:AClass .`);
  assert.deepEqual(failures(S.safeFrom(store, `${EX}s`)), [
    ["is", "s"],
    ["is", "s"],
    ["a", "x"],
    ["a.one", "y"],
    ["a.two", "y"],
  ]);
});

test("each root has every error it leads to, through a cycle and what other roots share", () => {
  // Each of ex:a and ex:b is a part of the other, and ex:c is outside with a part in it.
  const store = data(`
    ex:a a ex:Widget ; ex:status "final" ; ex:part ex:b .
    ex:b a ex:Widget ; ex:label "B" ; ex:status "lost" ; ex:part ex:a ; ex:maker ex:ada .
    ex:c a ex:Widget ; ex:label "C" ; ex:status "final" ; ex:part ex:b .
    ex:d a ex:Widget ; ex:label "D" ; ex:status "final" ; ex:maker ex:ada .
    ex:ada a ex:Maker ; ex:name "Ada" .`);
  const { dataset, queries } = counted(store);
  const { values, errors } = WidgetShape.safeAll(dataset);
  assert.deepEqual(
    errors.map(({ root, path }) => [root.value.slice(EX.length), path.join(".")]),
    [
      ["a", "label"],
      ["a", "part.status"],
      ["b", "status"],
      ["b", "part.label"],
      ["c", "part.status"],
      ["c", "part.part.label"],
    ],
  );
  // The maker was read for a root that failed, and is as good for one that does not.
  assert.deepEqual(
    values.map((each: any) => [each.label, each.maker.fullName]),
    [["D", "Ada"]],
  );
  const again = queries();
  const one = counted(store);
  for (const node of ["a", "b", "c", "d"]) WidgetShape.safeFrom(one.dataset, EX + node);
  assert.ok(again < one.queries());
  // By itself a root has the same errors as among others.
  assert.deepEqual(failures(WidgetShape.safeFrom(store, `${EX}c`)), [
    ["part.status", "b"],
    ["part.part.label", "a"],
  ]);
});

test("a count beside a shared property shape is checked on its property", () => {
  const { BookShape } = shapes(`
    ex:Author sh:path ex:author ; sh:datatype xsd:string .
    ex:BookShape a sh:NodeShape ; sh:targetClass ex:Book ;
      sh:property ex:Author , [ sh:path ex:author ; sh:minCount 1 ; sh:maxCount 1 ] .`);
  const store = data(`ex:a a ex:Book ; ex:author "Ada" . ex:b a ex:Book .`);
  const { values, errors } = BookShape!.safeAll(store);
  assert.deepEqual(
    values.map((book: any) => ({ ...book, $node: undefined })),
    [{ $shape: "BookShape", $node: undefined, author: "Ada" }],
  );
  assert.deepEqual(
    errors.map(({ path, reason }) => [path, reason]),
    [[["author"], "expected exactly 1 value(s), found 0"]],
  );
});
