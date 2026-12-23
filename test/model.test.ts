import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DataFactory } from "n3";
import type { Property, ShapeName, ValueType } from "../src/ir.ts";
import { SchemaError } from "../src/compile/declarations.ts";
import { buildModel } from "../src/compile/shacl.ts";
import type { ParsedTurtle } from "../src/compile/turtle.ts";
import { EX, model, objectShape, parse, PREFIXES } from "./helpers.ts";

const small = buildModel(
  parse(readFileSync(new URL("./fixtures/small.shapes.ttl", import.meta.url), "utf8")),
);
/** What `sh:class` makes of a type: the same, for the instances of the classes. */
const instance = (value: ValueType, ...classes: string[]): ValueType => ({
  kind: "instance",
  classes: classes.map((cls) => EX + cls),
  value,
});
const widget = objectShape(small.shapes, "WidgetShape");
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

test("a count is a non-negative integer, and anything else in its place is refused", () => {
  const members = "sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first )";
  const source = (counts: string, list: string) => `${PREFIXES}
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:p ; ${counts} ; sh:property [ ${members} ; ${list} ] ] .`;
  const property = (counts: string, list: string) => {
    const [only] =
      objectShape(buildModel(parse(source(counts, list))).shapes, "S").properties ?? [];
    assert.ok(only?.value.kind === "list");
    return [only.cardinality, { min: only.value.min, max: only.value.max }];
  };
  // Zero is a count, and no maximum is no limit.
  assert.deepEqual(property("sh:minCount 0", "sh:maxCount 0"), [
    { kind: "many", min: 0, max: null },
    { min: 0, max: 0 },
  ]);
  assert.deepEqual(property("sh:maxCount 0", "sh:minCount 0"), [
    { kind: "many", min: 0, max: 0 },
    { min: 0, max: null },
  ]);
  assert.deepEqual(property("sh:minCount 1 ; sh:maxCount 1", "sh:minCount 2 ; sh:maxCount 3"), [
    { kind: "one" },
    { min: 2, max: 3 },
  ]);

  for (const value of [`"many"`, `1.5`, `-1`, `1e2`, `""`, `ex:two`, `"0x10"`])
    for (const count of ["sh:minCount", "sh:maxCount"])
      for (const [counts, list] of [
        [`${count} ${value}`, "sh:minCount 0"],
        ["sh:minCount 0", `${count} ${value}`],
      ] as const) {
        const text = source(counts, list);
        assert.throws(
          () => buildModel(parse(text)),
          (error) => {
            assert.ok(error instanceof SchemaError, String(error));
            assert.ok(error.message.startsWith(`${count} `), error.message);
            assert.match(error.message, /is not a non-negative integer \(line 8\)$/);
            // The value itself is what is pointed at.
            assert.ok(error.range);
            assert.equal(text.slice(error.range.start, error.range.end), value);
            return true;
          },
          `${counts} / ${list}`,
        );
      }
  // A count that nothing reads is not looked at: this property shape is left out.
  assert.deepEqual(
    objectShape(
      model(
        `ex:S a sh:NodeShape ; sh:property [ sh:path ex:p ; sh:deactivated true ; sh:minCount "x" ] .`,
      ).shapes,
      "S",
    ).properties,
    [],
  );
});

test("a count has one value, and two are refused whichever is written first", () => {
  const source = (counts: string) =>
    `${PREFIXES}\nex:S a sh:NodeShape ; sh:property ex:P .\nex:P sh:path ex:p ; ${counts} .`;
  const refusal = (counts: string) => {
    const text = source(counts);
    try {
      buildModel(parse(text));
    } catch (error) {
      assert.ok(error instanceof SchemaError, String(error));
      assert.ok(error.range);
      return [error.message, text.slice(error.range.start, error.range.end)];
    }
    assert.fail(`${counts} was taken`);
  };
  // One of the two is a count, so the order they are read in must not decide.
  for (const count of ["sh:minCount", "sh:maxCount"]) {
    const message = `${count} has 2 values, and can have one (line 8)`;
    assert.deepEqual(refusal(`${count} 1, "many"`), [message, `"many"`]);
    assert.deepEqual(refusal(`${count} "many", 1`), [message, "1"]);
    // Two that are both counts do not agree on the bound either.
    assert.deepEqual(refusal(`${count} 1, 2`), [message, "2"]);
    assert.deepEqual(refusal(`${count} 2, 1`), [message, "1"]);
    assert.deepEqual(refusal(`${count} 1, 01`), [message, "01"]);
    // A value written again is the same triple, and is where it was first written.
    assert.deepEqual(refusal(`${count} 1, 2, 1`), [message, "2"]);
  }
  // The second value is pointed at where it is in another statement.
  assert.deepEqual(refusal(`sh:maxCount 1 .\nex:P sh:maxCount 2, 3`), [
    "sh:maxCount has 3 values, and can have one (line 9)",
    "2",
  ]);
  // One value written twice is one triple, and a minimum beside a maximum is one of each.
  const { shapes } = buildModel(parse(source("sh:minCount 1, 1 ; sh:maxCount 1 ; sh:maxCount 1")));
  const [twice] = objectShape(shapes, "S").properties;
  assert.deepEqual(twice?.cardinality, { kind: "one" });
});

test("a count that is not written as one term is named by what it is, at the nearest place known", () => {
  const refusal = (body: string) => {
    const text = PREFIXES + body;
    try {
      buildModel(parse(text));
    } catch (error) {
      assert.ok(error instanceof SchemaError, String(error));
      return [error.message, error.range && text.slice(error.range.start, error.range.end)];
    }
    assert.fail(`${body} was taken`);
  };
  const inline = (value: string) =>
    refusal(`ex:S a sh:NodeShape ;\n  sh:property [ sh:path ex:p ; sh:maxCount ${value} ] .`);
  // A blank node written in brackets is where its bracket is.
  assert.deepEqual(inline("[ ex:n 1 ]"), [
    "sh:maxCount is a blank node, not a non-negative integer (line 7)",
    "[",
  ]);
  // Nothing else here is located itself, so the property shape is pointed at. The
  // labels that the parser gives blank nodes are not part of the file.
  const shape = "[";
  assert.deepEqual(inline("( 1 )"), [
    "sh:maxCount is a list, not a non-negative integer (line 7)",
    shape,
  ]);
  assert.deepEqual(inline("()"), [
    "sh:maxCount is an empty list, not a non-negative integer (line 7)",
    shape,
  ]);
  assert.deepEqual(inline("_:b"), [
    "sh:maxCount is a blank node, not a non-negative integer (line 7)",
    shape,
  ]);
  assert.deepEqual(inline("1, ( 2 )"), [
    "sh:maxCount has 2 values, and can have one (line 7)",
    shape,
  ]);
  assert.deepEqual(
    refusal(`ex:S a sh:NodeShape ; sh:property ex:P .\nex:P sh:path ex:p ;\n  sh:minCount ( 1 ) .`),
    ["sh:minCount is a list, not a non-negative integer (line 7)", "ex:P"],
  );
  // A property shape that is a labelled blank node has no place of its own.
  assert.deepEqual(
    refusal(`ex:S a sh:NodeShape ; sh:property _:p .\n_:p sh:path ex:p ; sh:minCount ( 1 ) .`),
    ["sh:minCount is a list, not a non-negative integer", undefined],
  );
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
    as: "decimal",
  });
  assert.partialDeepStrictEqual(property("tag").value, { kind: "literal", as: "langString" });
  assert.deepEqual(property("size").value, {
    kind: "union",
    members: [
      { kind: "literal", datatype: `${XSD}integer`, as: "integer" },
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
  assert.deepEqual(property("homepage").value, { kind: "nodeKind", of: ["NamedNode"] });
});

test("shapes are referenced by name, or embedded when they are blank nodes", () => {
  assert.deepEqual(
    property("part").value,
    { kind: "shape", name: "WidgetShape" },
    "recursive sh:node",
  );
  assert.deepEqual(
    property("maker").value,
    instance({ kind: "shape", name: "MakerShape" as ShapeName }, "Maker"),
    "sh:class with one shape targeting it",
  );
  const origin = property("origin").value;
  assert.equal(origin.kind, "inline");
  assert.deepEqual(origin.kind === "inline" && origin.shape.properties.map((p) => p.name), [
    "country",
  ]);
});

test("names come from sh:name, and from the path when sh:name collides", () => {
  assert.equal(objectShape(small.shapes, "MakerShape").properties[0]?.name, "fullName");
  assert.deepEqual(
    widget.properties.map((p) => p.name),
    [
      ...[
        "label",
        "weight",
        "tag",
        "status",
        "size",
        "maker",
        "part",
        "origin",
        "homepage",
        "docs",
      ],
      ...["partOf", "makerName", "steps", "makers"],
    ],
  );
});

test("properties with the same local name are named by the predicate as written", () => {
  assert.deepEqual(
    objectShape(small.shapes, "MakerShape").properties.map((p) => p.name),
    ["fullName", "ex:alias", "alt:alias", "http://example.org/other/alias"],
  );

  /** Name -> predicate, for a shape with the given property shapes. */
  const names = (propertyShapes: string) => {
    const { shapes } = model(`
      @prefix dc: <http://purl.org/dc/terms/> . @prefix schema: <http://schema.org/> .
      ex:S a sh:NodeShape ; sh:property ${propertyShapes} .`);
    return objectShape(shapes, "S").properties.map((p) => [
      p.name,
      p.path.kind === "predicate" && p.path.iri,
    ]);
  };
  const dc = ["dc:title", "http://purl.org/dc/terms/title"];
  const schema = ["schema:title", "http://schema.org/title"];
  // Whichever is written first, and wherever the shared name comes from.
  assert.deepEqual(names(`[ sh:path dc:title ] , [ sh:path schema:title ]`), [dc, schema]);
  assert.deepEqual(names(`[ sh:path schema:title ] , [ sh:path dc:title ]`), [schema, dc]);
  assert.deepEqual(
    names(`[ sh:path dc:title ; sh:name "name" ] , [ sh:path schema:title ; sh:name "name" ]`),
    [dc, schema],
  );
  // A camel-cased name cannot be the same as one with a colon in it.
  assert.deepEqual(
    names(`[ sh:path dc:title ] , [ sh:path schema:title ] , [ sh:path ex:dcTitle ]`),
    [dc, schema, ["dcTitle", "http://example.org/dcTitle"]],
  );
  // The same path twice is left to a number, and only another path makes the name give way.
  const literal = `[ sh:path dc:title ; sh:nodeKind sh:Literal ]`;
  const twice = `${literal} , ${literal}`;
  assert.deepEqual(names(twice), [
    ["title", dc[1]],
    ["title2", dc[1]],
  ]);
  assert.deepEqual(names(`${twice} , [ sh:path schema:title ]`), [
    dc,
    ["dc:title2", dc[1]],
    schema,
  ]);
  // The number is not one that another property is called, wherever that one is written.
  const title2 = ["title2", "http://purl.org/dc/terms/title2"];
  assert.deepEqual(names(`${twice} , [ sh:path dc:title2 ]`), [
    ["title", dc[1]],
    ["title3", dc[1]],
    title2,
  ]);
  assert.deepEqual(names(`[ sh:path dc:title2 ] , ${twice}`), [
    title2,
    ["title", dc[1]],
    ["title3", dc[1]],
  ]);
  assert.deepEqual(names(`${literal} , [ sh:path dc:title2 ] , ${literal}`), [
    ["title", dc[1]],
    title2,
    ["title3", dc[1]],
  ]);
});

test("a property shape that only counts bounds the others on its path", () => {
  /** Name -> cardinality, for a shape with the given property shapes. */
  const counts = (propertyShapes: string) => {
    const { shapes } = model(`
      ex:Title sh:path ex:title ; sh:datatype xsd:string ; sh:maxCount 3 .
      ex:S a sh:NodeShape ; sh:property ${propertyShapes} .`);
    return objectShape(shapes, "S").properties.map((p) => [p.name, p.cardinality, p.value.kind]);
  };
  const title = (cardinality: object, kind = "literal") => ["title", cardinality, kind];
  const one = title({ kind: "one" });
  const several = title({ kind: "many", min: 1, max: 3 });

  // Whichever is written first.
  assert.deepEqual(counts(`ex:Title , [ sh:path ex:title ; sh:minCount 1 ]`), [several]);
  assert.deepEqual(counts(`[ sh:path ex:title ; sh:minCount 1 ] , ex:Title`), [several]);
  // The narrower of two counts holds, and there may be any number of them.
  assert.deepEqual(counts(`ex:Title , [ sh:path ex:title ; sh:maxCount 5 ; sh:minCount 1 ]`), [
    several,
  ]);
  assert.deepEqual(
    counts(
      `ex:Title , [ sh:path ex:title ; sh:minCount 1 ] , [ sh:path ex:title ; sh:maxCount 1 ]`,
    ),
    [one],
  );
  // How a violation is reported says nothing of the values.
  assert.deepEqual(
    counts(`ex:Title , [ a sh:PropertyShape ; sh:path ex:title ; sh:minCount 1 ;
      sh:severity sh:Warning ; sh:message "A title is missing" ]`),
    [several],
  );
  // With nothing else on the path they are one property of any values.
  assert.deepEqual(
    counts(`[ sh:path ex:title ; sh:minCount 1 ] , [ sh:path ex:title ; sh:maxCount 1 ]`),
    [title({ kind: "one" }, "term")],
  );
  // SHACL counts the same values for each, so the counts of one that is a property hold too.
  assert.deepEqual(
    counts(`ex:Title , [ sh:path ex:title ; sh:nodeKind sh:Literal ; sh:minCount 1 ]`),
    [several, ["title2", { kind: "many", min: 1, max: 3 }, "nodeKind"]],
  );
  // Another path, or a name, is another property.
  assert.deepEqual(
    counts(`ex:Title , [ sh:path ex:other ; sh:minCount 1 ]`).map(([name]) => name),
    ["title", "other"],
  );
  assert.deepEqual(
    counts(`ex:Title , [ sh:path ex:title ; sh:name "heading" ; sh:minCount 1 ]`).map(
      ([name]) => name,
    ),
    ["title", "heading"],
  );
});

test("a count needs no name, on a path where another property shape has one", () => {
  const path = "sh:path ( ex:maker ex:name )";
  const named = `[ ${path} ; sh:name "maker name" ; sh:datatype xsd:string ; sh:maxCount 1 ]`;
  const shape = (propertyShapes: string) =>
    objectShape(model(`ex:S a sh:NodeShape ; sh:property ${propertyShapes} .`).shapes, "S");
  const count = `[ ${path} ; sh:minCount 1 ]`;
  for (const both of [`${named} , ${count}`, `${count} , ${named}`]) {
    const { properties, skipped } = shape(both);
    assert.deepEqual(
      properties.map((p) => [p.name, p.cardinality]),
      [["makerName", { kind: "one" }]],
    );
    assert.deepEqual(skipped, []);
  }
  // One that says more is left out, but what it counts still holds.
  const more = shape(`${named} , [ ${path} ; sh:minCount 1 ; sh:minLength 2 ]`);
  assert.deepEqual(more.properties[0]?.cardinality, { kind: "one" });
  assert.equal(more.skipped.length, 1);
  // With no name on the path there is no property for the count.
  const none = shape(`${count} , [ ${path} ; sh:datatype xsd:string ]`);
  assert.deepEqual(none.properties, []);
  assert.equal(none.skipped.length, 2);
});

test("counts beside the property shape that types the members of a list are counts of the list", () => {
  const path = "sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first )";
  const list = (nested: string) => {
    const { shapes } = model(
      `ex:S a sh:NodeShape ; sh:property [ sh:path ex:list ; sh:property ${nested} ] .`,
    );
    const [property] = objectShape(shapes, "S").properties;
    assert.ok(property?.value.kind === "list");
    const { member, min, max } = property.value;
    return { member: member.kind, min, max, untyped: property.untyped };
  };
  const typed = `[ ${path} ; sh:datatype xsd:string ; sh:maxCount 3 ]`;
  const count = `[ ${path} ; sh:minCount 1 ]`;
  const both = { member: "literal", min: 1, max: 3, untyped: [] };
  assert.deepEqual(list(`${typed} , ${count}`), both);
  assert.deepEqual(list(`${count} , ${typed}`), both);
  assert.deepEqual(list(count), { member: "term", min: 1, max: null, untyped: [] });
  // Of two that describe the members one is read, and the other is recorded.
  assert.deepEqual(list(`${typed} , ${count} , [ ${path} ; sh:nodeKind sh:Literal ]`), {
    ...both,
    untyped: ["sh:property"],
  });
});

test("a property cannot be named toJSON, which the runtime defines", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:toJSON ] .`);
  assert.deepEqual(
    objectShape(shapes, "S").properties.map((p) => p.name),
    ["toJSON2"],
  );
});

test("what the type cannot express is recorded, not dropped silently", () => {
  assert.deepEqual(property("label").untyped, ["sh:pattern"]);
  assert.deepEqual(widget.skipped, [
    "anonymous property shape: a path that is not a single predicate needs sh:name",
  ]);
});

test("a constraint that did not decide the value type is recorded", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:node ex:S ; sh:class ex:C ] ;
      sh:property [ sh:path ex:b ; sh:datatype xsd:string ; sh:in ( "x" ) ; sh:or ( ex:S ) ; sh:xone ( ex:S ) ] ;
      sh:property [ sh:path ex:c ; sh:node ex:S ; sh:property [ sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ] ] ;
      sh:property [ sh:path ex:d ; sh:node ex:S ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:e ; sh:class ex:C ] .`);
  const untyped = objectShape(shapes, "S").properties.map((each) => [
    each.value.kind,
    each.untyped,
  ]);
  assert.deepEqual(untyped, [
    ["instance", []],
    ["shape", ["sh:datatype", "sh:in", "sh:xone"]],
    ["list", ["sh:node"]],
    ["only", []],
    ["instance", []],
  ]);
});

test("constraints left out are recorded wherever they are written", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:node ex:S, ex:T ] ;
      sh:property [ sh:path ex:b ; sh:node ex:S, ex:Typo ] ;
      sh:property [ sh:path ex:c ; sh:or ( [ sh:node ex:S ; sh:class ex:C ; sh:minLength 1 ] ex:T ) ] ;
      sh:property [ sh:path ex:d ;
        sh:property [ sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ; sh:node ex:S ; sh:pattern "x" ] ] .
    ex:T a sh:NodeShape ; sh:property [ sh:path ex:e ; sh:pattern "x" ] .`);
  const properties = objectShape(shapes, "S").properties ?? [];
  assert.deepEqual(
    properties.map((each) => [each.value.kind, each.untyped]),
    [
      ["shape", ["sh:node"]],
      // The one that is not described is used, so that tsc reports it.
      ["undescribed", ["sh:node"]],
      // sh:pattern is on a property of ex:T, whose own doc comment names it.
      ["union", ["sh:minLength"]],
      ["list", ["sh:pattern"]],
    ],
  );
});

test("a target that is not read is recorded", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ; sh:targetClass ex:C ; sh:targetNode ex:n ; sh:targetSubjectsOf ex:p ;
      sh:property [ sh:path ex:p ] .
    ex:U a sh:NodeShape ; sh:targetObjectsOf ex:p ; sh:or ( ex:S ) .`);
  assert.deepEqual(shapes["S" as ShapeName]?.untyped, ["sh:targetNode", "sh:targetSubjectsOf"]);
  assert.deepEqual(shapes["U" as ShapeName]?.untyped, ["sh:targetObjectsOf"]);
});

test("a nested property with the list-member path makes the value a list", () => {
  const XSD = "http://www.w3.org/2001/XMLSchema#";
  assert.deepEqual(property("steps").value, {
    kind: "list",
    member: { kind: "literal", datatype: `${XSD}string`, as: "string" },
    min: 0,
    max: null,
  });
  assert.deepEqual(property("steps").cardinality, { kind: "optional" });
  assert.deepEqual(property("steps").untyped, [], "the nested sh:property is accounted for");
  assert.deepEqual(property("makers").value, {
    kind: "list",
    member: { kind: "shape", name: "MakerShape" },
    min: 0,
    max: null,
  });
});

test("nested properties make an inline shape when nothing else decides the type", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:maxCount 1 ;
        sh:property [ sh:path ex:x ; sh:datatype xsd:string ; sh:maxCount 1 ] , [ sh:path ex:y ; sh:node ex:S ] ] ;
      sh:property [ sh:path ex:b ; sh:node ex:S ; sh:property [ sh:path ex:x ] ] ;
      sh:property [ sh:path ex:c ; sh:datatype xsd:string ; sh:property [ sh:path ex:x ] ] ;
      sh:property [ sh:path ex:d ; sh:property [ sh:path ex:x ] ,
        [ sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ; sh:datatype xsd:string ] ] ;
      sh:property [ sh:path ex:e ; sh:property [ sh:path ex:x ; sh:deactivated true ] ] .`);
  const [a, ...rest] = objectShape(shapes, "S").properties ?? [];
  assert.ok(a?.value.kind === "inline");
  assert.deepEqual(a.untyped, []);
  assert.deepEqual(
    a.value.shape.properties.map((each) => [each.name, each.value.kind, each.cardinality.kind]),
    [
      ["x", "literal", "optional"],
      ["y", "shape", "many"],
    ],
  );
  assert.deepEqual(
    rest.map((each) => [each.value.kind, each.untyped]),
    [
      // Each of these says more about the value, so the nested properties are left out.
      ["shape", ["sh:property"]],
      ["literal", ["sh:property"]],
      // The list-member property is used. The other is not.
      ["list", ["sh:property"]],
      ["term", []],
    ],
  );
});

test("what is not read at each level is recorded: a node kind SHACL does not have, and counts on a member of sh:or", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:nodeKind sh:Resource ; sh:minCount 1 ] ;
      sh:property [ sh:path ex:b ; sh:nodeKind sh:IRI ; sh:name "b" ; sh:description "B" ] ;
      sh:property [ sh:path ex:c ; sh:maxCount 1 ; sh:property [
        sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ; sh:name "step" ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 3 ] ] ;
      sh:property [ sh:path ex:d ; sh:or ( [ sh:datatype xsd:string ; sh:minCount 2 ; sh:nodeKind sh:Literal ] ex:S ) ] .`);
  assert.deepEqual(
    objectShape(shapes, "S").properties.map((each) => [each.value.kind, each.untyped]),
    [
      ["term", ["sh:nodeKind"]],
      ["nodeKind", []],
      ["list", []],
      ["union", ["sh:minCount"]],
    ],
  );
  // The counts on the members of a list are the list's own.
  const list = objectShape(shapes, "S").properties[2]?.value;
  assert.ok(list?.kind === "list");
  assert.deepEqual([list.min, list.max], [1, 3]);
});

test("a deactivated property shape is left out, also where it would make a value a list", () => {
  const members = `sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first )`;
  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:datatype xsd:string ; sh:property [ sh:deactivated true ; ${members} ; sh:datatype xsd:integer ] ] ;
      sh:property [ sh:path ex:b ; sh:deactivated true ] ;
      sh:property [ sh:path ex:c ; sh:property [ sh:deactivated true ; ${members} ] , [ ${members} ; sh:datatype xsd:string ] ] .`);
  const string = {
    kind: "literal",
    datatype: "http://www.w3.org/2001/XMLSchema#string",
    as: "string",
  };
  assert.deepEqual(
    objectShape(shapes, "S").properties.map((each) => [each.name, each.value, each.untyped]),
    [
      ["a", string, []],
      ["c", { kind: "list", member: string, min: 0, max: null }, []],
    ],
  );
});

test("sh:nodeKind alone says which terms a value may be", () => {
  const kinds = [
    "IRI",
    "BlankNode",
    "Literal",
    "BlankNodeOrIRI",
    "IRIOrLiteral",
    "BlankNodeOrLiteral",
  ];
  const { shapes } = model(`
    ex:S a sh:NodeShape ; sh:property ${kinds.map((kind) => `[ sh:path ex:${kind} ; sh:nodeKind sh:${kind} ]`)} .`);
  const properties = objectShape(shapes, "S").properties ?? [];
  assert.deepEqual(
    properties.map((each) => each.value),
    [
      { kind: "nodeKind", of: ["NamedNode"] },
      { kind: "nodeKind", of: ["BlankNode"] },
      { kind: "nodeKind", of: ["Literal"] },
      { kind: "nodeKind", of: ["NamedNode", "BlankNode"] },
      { kind: "nodeKind", of: ["NamedNode", "Literal"] },
      { kind: "nodeKind", of: ["BlankNode", "Literal"] },
    ],
  );
  assert.deepEqual(
    properties.flatMap((each) => each.untyped),
    [],
  );
});

test("sh:class is the one shape that targets the class, and otherwise a node of either kind", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ; sh:targetClass ex:One, ex:Two ;
      sh:property [ sh:path ex:one ; sh:class ex:One ] ;
      sh:property [ sh:path ex:none ; sh:class ex:None ] ;
      sh:property [ sh:path ex:two ; sh:class ex:Two ] ;
      sh:property [ sh:path ex:named ; sh:class ex:None ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:blank ; sh:class ex:Two ; sh:nodeKind sh:BlankNode ] ;
      sh:property [ sh:path ex:neither ; sh:class ex:None ; sh:nodeKind sh:Literal ] .
    ex:T a sh:NodeShape ; sh:targetClass ex:Two .`);
  assert.deepEqual(
    objectShape(shapes, "S").properties.map((each) => [each.name, each.value, each.untyped]),
    [
      ["one", instance({ kind: "shape", name: "S" as ShapeName }, "One"), []],
      ["none", instance({ kind: "nodeKind", of: ["NamedNode", "BlankNode"] }, "None"), []],
      ["two", instance({ kind: "nodeKind", of: ["NamedNode", "BlankNode"] }, "Two"), []],
      // sh:nodeKind narrows what the class leaves open.
      ["named", instance({ kind: "nodeKind", of: ["NamedNode"] }, "None"), []],
      ["blank", instance({ kind: "nodeKind", of: ["BlankNode"] }, "Two"), []],
      ["neither", instance({ kind: "nodeKind", of: [] }, "None"), []],
    ],
  );
});

test("a shape that is also a class targets itself, for sh:class as for its own instances", () => {
  const { shapes } = model(`
    ex:Person a sh:NodeShape, rdfs:Class .
    # Said twice over, which is still one shape for the class.
    ex:Group a sh:NodeShape, rdfs:Class ; sh:targetClass ex:Group .
    # A class that is no shape is only a class.
    ex:Place a rdfs:Class .
    ex:Team a sh:NodeShape ;
      sh:property [ sh:path ex:member ; sh:class ex:Person ] ;
      sh:property [ sh:path ex:within ; sh:class ex:Group ] ;
      sh:property [ sh:path ex:at ; sh:class ex:Place ] .`);
  const targets = (name: string) => objectShape(shapes, name).targetClasses;
  assert.deepEqual(targets("Person"), ["http://example.org/Person"]);
  assert.deepEqual(targets("Group"), ["http://example.org/Group"]);
  assert.deepEqual(Object.keys(shapes), ["Person", "Group", "Team"]);
  assert.deepEqual(
    objectShape(shapes, "Team").properties.map((each) => each.value),
    [
      instance({ kind: "shape", name: "Person" as ShapeName }, "Person"),
      instance({ kind: "shape", name: "Group" as ShapeName }, "Group"),
      instance({ kind: "nodeKind", of: ["NamedNode", "BlankNode"] }, "Place"),
    ],
  );
});

test("a class is an IRI, so a literal that spells one names no class", () => {
  const { shapes } = model(`
    ex:Person a sh:NodeShape ; sh:targetClass ex:PersonClass, "http://example.org/Other" .
    ex:Team a sh:NodeShape ;
      sh:property [ sh:path ex:member ; sh:class ex:PersonClass ] ;
      sh:property [ sh:path ex:guest ; sh:class "http://example.org/PersonClass" ] .`);
  assert.deepEqual(objectShape(shapes, "Person").targetClasses, ["http://example.org/PersonClass"]);
  assert.deepEqual(
    objectShape(shapes, "Team").properties.map((each) => [each.value.kind, each.untyped]),
    [
      ["instance", []],
      // No node is an instance of a literal, so it is not checked, and the doc comment says so.
      ["nodeKind", ["sh:class"]],
    ],
  );
});

test("sh:nodeKind beside another constraint is kept with it", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:node ex:S ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:b ; sh:or ( ex:S ex:T ) ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:c ; sh:node ex:S ; sh:nodeKind sh:BlankNodeOrIRI ] ;
      sh:property [ sh:path ex:d ; sh:class ex:Unshaped ; sh:nodeKind sh:IRI ] .
    ex:T a sh:NodeShape .`);
  const s = { kind: "shape", name: "S" };
  assert.deepEqual(
    objectShape(shapes, "S").properties.map((each) => each.value),
    [
      { kind: "only", of: ["NamedNode"], value: s },
      {
        kind: "only",
        of: ["NamedNode"],
        value: { kind: "union", members: [s, { kind: "shape", name: "T" }] },
      },
      { kind: "only", of: ["NamedNode", "BlankNode"], value: s },
      instance({ kind: "nodeKind", of: ["NamedNode"] }, "Unshaped"),
    ],
  );
});

test("sh:class is kept wherever it is written, with every class in order", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ; sh:targetClass ex:T ; sh:class ex:B, ex:A ;
      sh:property [ sh:path ex:p ; sh:node ex:S ; sh:class ex:D, ex:C ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:q ; sh:node [ sh:class ex:A ; sh:property [ sh:path ex:r ] ] ] .
    ex:U a sh:NodeShape ; sh:class ex:A ; sh:or ( ex:S ) .`);
  const s = objectShape(shapes, "S");
  assert.deepEqual([s.classes, s.untyped], [[`${EX}B`, `${EX}A`], []]);
  assert.deepEqual(
    s.properties[0]?.value,
    instance(
      { kind: "only", of: ["NamedNode"], value: { kind: "shape", name: "S" as ShapeName } },
      "D",
      "C",
    ),
  );
  assert.partialDeepStrictEqual(s.properties[1]?.value, {
    kind: "inline",
    shape: { classes: [`${EX}A`] },
  });
  const u = shapes["U" as ShapeName];
  assert.deepEqual(
    u?.kind === "union" && u.value,
    instance({ kind: "shape", name: "S" as ShapeName }, "A"),
  );
});

test("a reference to a named shape that the file does not describe is not a shape", () => {
  const source = `
    @prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <http://example.org/> .
    @prefix dash: <http://datashapes.org/dash#> .
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:node ex:PersonShap ] ;
      sh:property [ sh:path ex:b ; sh:or ( ex:S ex:person-shap ) ] ;
      sh:property [ sh:path ex:c ; sh:node dash:ListShape ] ;
      sh:property [ sh:path ex:d ; sh:node ex:Labelled ] .
    ex:Labelled <http://www.w3.org/2000/01/rdf-schema#label> "Only a label" .`;
  // Offsets into the source are checked, so it is parsed as written.
  const { shapes } = buildModel(parse(source));
  const [a, b, c, d] = objectShape(shapes, "S").properties.map((each) => each.value);
  const written = (value: ValueType | undefined) =>
    value?.kind === "undescribed" &&
    value.source &&
    source.slice(value.source.start, value.source.end);

  assert.partialDeepStrictEqual(a, {
    kind: "undescribed",
    iri: "http://example.org/PersonShap",
    name: "PersonShap",
  });
  assert.equal(written(a), "ex:PersonShap");
  assert.ok(b?.kind === "union");
  assert.deepEqual(b.members[0], { kind: "shape", name: "S" });
  assert.partialDeepStrictEqual(b.members[1], { kind: "undescribed", name: "PersonShap" });
  assert.equal(written(b.members[1]), "ex:person-shap");
  assert.partialDeepStrictEqual(c, {
    kind: "undescribed",
    iri: "http://datashapes.org/dash#ListShape",
  });
  // Any triple about the node counts as describing it.
  assert.deepEqual(d, { kind: "shape", name: "Labelled" });
  assert.deepEqual(Object.keys(shapes), ["S", "Labelled"]);
});

test("every form of property path is parsed", () => {
  const p = (local: string) => ({ kind: "predicate", iri: EX + local });
  assert.deepEqual(property("label").path, p("label"));
  assert.deepEqual(property("partOf").path, { kind: "inverse", path: p("part") });
  assert.deepEqual(property("makerName").path, {
    kind: "sequence",
    paths: [p("maker"), p("name")],
  });

  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:name "a" ; sh:path [ sh:alternativePath ( ex:x [ sh:inversePath ex:y ] ) ] ] ;
      sh:property [ sh:name "b" ; sh:path ( [ sh:zeroOrMorePath ex:x ] [ sh:oneOrMorePath ex:y ] [ sh:zeroOrOnePath ex:z ] ) ] ;
      sh:property [ sh:name "c" ; sh:path [ ex:notAPath ex:x ] ] .`);
  const s = objectShape(shapes, "S");
  assert.deepEqual(
    s.properties.map((each) => each.path),
    [
      { kind: "alternative", paths: [p("x"), { kind: "inverse", path: p("y") }] },
      {
        kind: "sequence",
        paths: [
          { kind: "zeroOrMore", path: p("x") },
          { kind: "oneOrMore", path: p("y") },
          { kind: "zeroOrOne", path: p("z") },
        ],
      },
    ],
  );
  assert.deepEqual(s.skipped, ["anonymous property shape: no usable sh:path"]);
});

test("an RDF list in the shapes is read to its end, and one that loops is read once round", () => {
  const values = (turtle: ParsedTurtle) =>
    objectShape(buildModel(turtle).shapes, "S").properties.map(
      (each) => each.value.kind === "enum" && each.value.values.map((value) => value.value),
    );
  const looped = parse(`${PREFIXES}
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:p ; sh:in _:a ] .
    _:a rdf:first "a" ; rdf:rest _:b . _:b rdf:first "b" ; rdf:rest _:a .`);
  assert.deepEqual(values(looped), [["a", "b"]]);

  // A blank node and an IRI may be called the same, and are still two cells.
  const { blankNode, namedNode, literal, quad } = DataFactory;
  const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
  const [first, rest, nil] = [RDF + "first", RDF + "rest", RDF + "nil"].map(namedNode);
  assert.ok(first && rest && nil);
  const alike = parse(`${PREFIXES}
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:p ; sh:in ex:list ] .
    ex:list rdf:first "a" .`);
  alike.store.addQuads([
    quad(namedNode(`${EX}list`), rest, blankNode("cell")),
    quad(blankNode("cell"), first, literal("b")),
    quad(blankNode("cell"), rest, namedNode("cell")),
    quad(namedNode("cell"), first, literal("c")),
    quad(namedNode("cell"), rest, nil),
  ]);
  assert.deepEqual(values(alike), [["a", "b", "c"]]);
});

test("a blank-node shape that refers to itself falls back to a term", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:p ; sh:node _:loop ] .
    _:loop sh:property [ sh:path ex:q ; sh:node _:loop ] .`);
  const [p] = objectShape(shapes, "S").properties ?? [];
  assert.ok(p?.value.kind === "inline");
  assert.deepEqual(p.value.shape.properties[0]?.value, { kind: "term" });
  assert.deepEqual(p.value.shape.properties[0]?.untyped, ["a constraint that refers to itself"]);
});

test("a property shape that two shapes share leads back to a named shape in whichever is declared first", () => {
  const friend = "ex:Friend sh:path ex:friend ; sh:node ex:B .";
  const a = "ex:A a sh:NodeShape ; sh:property ex:Friend .";
  const b = "ex:B a sh:NodeShape ; sh:property ex:Friend .";
  // A named constraint that contains itself, reached from two shapes, is still found out.
  const loop = `ex:Loop sh:or ( ex:Loop ex:B [ sh:nodeKind sh:Literal ] ) .
    ex:C a sh:NodeShape ; sh:property [ sh:path ex:c ; sh:node ex:D ; sh:or ( ex:Loop ) ] .
    ex:D a sh:NodeShape ; sh:property [ sh:path ex:d ; sh:or ( ex:Loop ) ] .`;
  for (const declared of [`${a} ${b}`, `${b} ${a}`]) {
    const { shapes } = model(`
      ${declared} ${friend} ${loop}`);
    const value = (shape: string) =>
      objectShape(shapes, shape).properties.map((each) => each.value);
    assert.deepEqual(value("A"), [{ kind: "shape", name: "B" }], declared);
    assert.deepEqual(value("B"), [{ kind: "shape", name: "B" }], declared);
    const d = objectShape(shapes, "D").properties[0];
    assert.deepEqual(
      [d?.value, d?.untyped],
      [
        {
          kind: "union",
          members: [
            { kind: "term" },
            { kind: "shape", name: "B" },
            { kind: "nodeKind", of: ["Literal"] },
          ],
        },
        ["a constraint that refers to itself"],
      ],
    );
  }
});

test("a constraint that contains itself ends in a term, and one used twice is worked out twice", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property _:direct , _:mutual , [ sh:path ex:list ; sh:property _:members ] ,
        [ sh:path ex:first ; sh:or ( _:shared ex:S ) ] , [ sh:path ex:second ; sh:or ( _:shared ex:S ) ] ,
        [ sh:path ex:self ; sh:node ex:S ] .
    _:direct sh:path ex:direct ; sh:or ( _:direct ex:S ) .
    _:mutual sh:path ex:mutual ; sh:or ( _:other ex:S ) .
    _:other sh:or ( _:mutual ex:S ) ; sh:pattern "x" .
    _:members sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ; sh:property _:members .
    _:shared sh:datatype xsd:string ; sh:pattern "x" .`);
  const s = { kind: "shape", name: "S" };
  const term = { kind: "term" };
  const string = {
    kind: "literal",
    datatype: "http://www.w3.org/2001/XMLSchema#string",
    as: "string",
  };
  const recursive = "a constraint that refers to itself";
  const properties = objectShape(shapes, "S").properties ?? [];
  assert.deepEqual(
    Object.fromEntries(properties.map((each) => [each.name, [each.value, each.untyped]])),
    {
      direct: [{ kind: "union", members: [term, s] }, [recursive]],
      mutual: [
        { kind: "union", members: [{ kind: "union", members: [term, s] }, s] },
        [recursive, "sh:pattern"],
      ],
      list: [
        {
          kind: "list",
          member: { kind: "list", member: term, min: 0, max: null },
          min: 0,
          max: null,
        },
        [recursive],
      ],
      // Not a loop: the same constraint under two properties.
      first: [{ kind: "union", members: [string, s] }, ["sh:pattern"]],
      second: [{ kind: "union", members: [string, s] }, ["sh:pattern"]],
      self: [s, []],
    },
  );
});

test("a shape that is an sh:or or sh:xone of shapes is a union with a name, declared or not", () => {
  const books = `ex:Book a sh:NodeShape ; sh:targetClass ex:B . ex:Box a sh:NodeShape ; sh:targetClass ex:X .`;
  for (const by of ["sh:or", "sh:xone"])
    for (const declared of ["", "a sh:NodeShape ;"]) {
      const { shapes } = model(`
        ex:Item ${declared} rdfs:label "Item" ; sh:targetClass ex:I ; ${by} ( ex:Book ex:Box ex:Gone [ sh:node ex:Book ; sh:nodeKind sh:IRI ] ) .
        ex:Shelf a sh:NodeShape ; sh:property [ sh:path ex:holds ; sh:node ex:Item ] , [ sh:path ex:keeps ; sh:or ( ex:Item ex:Shelf ) ] .
        ${books}`);
      assert.deepEqual(Object.keys(shapes), ["Item", "Shelf", "Book", "Box"]);
      const book = { kind: "shape", name: "Book" };
      const item = shapes["Item" as ShapeName];
      assert.partialDeepStrictEqual(item, {
        kind: "union",
        iri: `${EX}Item`,
        label: "Item",
        targetClasses: [`${EX}I`],
        untyped: [],
      });
      assert.partialDeepStrictEqual(item?.kind === "union" && item.value, {
        kind: "union",
        members: [
          book,
          { kind: "shape", name: "Box" },
          { kind: "undescribed", name: "Gone" },
          { kind: "only", of: ["NamedNode"], value: book },
        ],
      });
      // It is referred to by its name, also in another union.
      const [holds, keeps] = objectShape(shapes, "Shelf").properties;
      assert.deepEqual(holds?.value, { kind: "shape", name: "Item" });
      assert.deepEqual(keeps?.value, {
        kind: "union",
        members: [
          { kind: "shape", name: "Item" },
          { kind: "shape", name: "Shelf" },
        ],
      });
    }
});

test("an sh:or with a member that is not an object has no name, and is written out where it is used", () => {
  const { shapes } = model(`
    ex:Size a sh:NodeShape ; sh:or ( ex:Box [ sh:datatype xsd:string ] ) .
    ex:Names a sh:NodeShape ; sh:or ( ex:Box [ sh:property [ sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ] ] ) .
    ex:Outer a sh:NodeShape ; sh:or ( ex:Box ex:Size ) .
    ex:Box a sh:NodeShape ; sh:property [ sh:path ex:size ; sh:node ex:Size ] .`);
  assert.deepEqual(Object.keys(shapes), ["Box"]);
  assert.deepEqual(objectShape(shapes, "Box").properties[0]?.value, {
    kind: "union",
    members: [
      { kind: "shape", name: "Box" },
      { kind: "literal", datatype: "http://www.w3.org/2001/XMLSchema#string", as: "string" },
    ],
  });
});

test("a shape with properties is an object, and says which of its own constraints are left out", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ; sh:targetClass ex:C ; sh:closed true ; sh:ignoredProperties ( rdf:type ) ;
      sh:or ( ex:A ex:B ) ; sh:property [ sh:path ex:p ; sh:or ( [ sh:property [ sh:path ex:q ] ; sh:closed true ] ex:A ) ] .
    ex:A a sh:NodeShape . ex:B a sh:NodeShape ; sh:property [ sh:path ex:b ] .`);
  const s = objectShape(shapes, "S");
  assert.deepEqual(s.untyped, ["sh:closed", "sh:or"]);
  // A blank-node shape has no doc comment of its own, so the property that has it says so.
  assert.deepEqual(s.properties[0]?.untyped, ["sh:closed"]);
  assert.deepEqual(objectShape(shapes, "A").untyped, []);
});

test("a union may lead back to itself through an object, and otherwise is refused where it is declared", () => {
  const { shapes } = model(`
    ex:Reading a sh:NodeShape ; sh:or ( ex:Book ex:Chapter ) .
    ex:Book a sh:NodeShape ; sh:property [ sh:path ex:cites ; sh:node ex:Reading ] .
    ex:Chapter a sh:NodeShape ; sh:property [ sh:path ex:in ; sh:node ex:Book ] .`);
  assert.deepEqual(objectShape(shapes, "Book").properties[0]?.value, {
    kind: "shape",
    name: "Reading",
  });

  const refused = (body: string) => {
    const source = PREFIXES + body;
    try {
      buildModel(parse(source));
    } catch (thrown) {
      assert.ok(thrown instanceof SchemaError && thrown.range);
      return [thrown.message, source.slice(thrown.range.start, thrown.range.end)];
    }
    assert.fail(`not refused: ${body}`);
  };
  const book = "ex:Book a sh:NodeShape .";
  const message = (name: string) =>
    `${name} is a union that contains itself, so nothing says what its values are (line 6)`;
  for (const body of [
    `ex:A a sh:NodeShape ; sh:or ( ex:A ex:Book ) . ${book}`,
    `ex:A a sh:NodeShape ; sh:or ( ex:B ) . ex:B a sh:NodeShape ; sh:or ( ex:A ) . ${book}`,
    `ex:A a sh:NodeShape ; sh:or ( ex:Book [ sh:or ( ex:B ) ] ) . ex:B sh:xone ( ex:Book ex:A ) . ${book}`,
  ])
    assert.deepEqual(refused(body), [message("A"), "ex:A"]);
});
