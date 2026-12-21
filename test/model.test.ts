import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DataFactory } from "n3";
import type { Property, ShapeName, ValueType } from "../src/ir.ts";
import { SchemaError } from "../src/compile/declarations.ts";
import { buildModel } from "../src/compile/shacl.ts";
import type { ParsedTurtle } from "../src/compile/turtle.ts";
import { EX, model, parse, PREFIXES } from "./helpers.ts";

const small = buildModel(
  parse(readFileSync(new URL("./fixtures/small.shapes.ttl", import.meta.url), "utf8")),
);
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

test("a count is a non-negative integer, and anything else in its place is refused", () => {
  const members = "sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first )";
  const source = (counts: string, list: string) => `${PREFIXES}
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:p ; ${counts} ; sh:property [ ${members} ; ${list} ] ] .`;
  const property = (counts: string, list: string) => {
    const [only] =
      buildModel(parse(source(counts, list))).shapes["S" as ShapeName]?.properties ?? [];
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
    model(
      `ex:S a sh:NodeShape ; sh:property [ sh:path ex:p ; sh:deactivated true ; sh:minCount "x" ] .`,
    ).shapes["S" as ShapeName]?.properties,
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
  const [twice] = buildModel(parse(source("sh:minCount 1, 1 ; sh:maxCount 1 ; sh:maxCount 1")))
    .shapes["S" as ShapeName]!.properties;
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
    small.shapes["MakerShape" as ShapeName]?.properties.map((p) => p.name),
    ["fullName", "ex:alias", "alt:alias", "http://example.org/other/alias"],
  );

  /** Name -> predicate, for a shape with the given property shapes. */
  const names = (propertyShapes: string) => {
    const { shapes } = model(`
      @prefix dc: <http://purl.org/dc/terms/> . @prefix schema: <http://schema.org/> .
      ex:S a sh:NodeShape ; sh:property ${propertyShapes} .`);
    return shapes["S" as ShapeName]?.properties.map((p) => [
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
  const twice = `[ sh:path dc:title ] , [ sh:path dc:title ]`;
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
  assert.deepEqual(names(`[ sh:path dc:title ] , [ sh:path dc:title2 ] , [ sh:path dc:title ]`), [
    ["title", dc[1]],
    title2,
    ["title3", dc[1]],
  ]);
});

test("a property cannot be named toJSON, which the runtime defines", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:toJSON ] .`);
  assert.deepEqual(
    shapes["S" as ShapeName]?.properties.map((p) => p.name),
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
  const untyped = shapes["S" as ShapeName]?.properties.map((each) => [
    each.value.kind,
    each.untyped,
  ]);
  assert.deepEqual(untyped, [
    ["shape", ["sh:class"]],
    ["shape", ["sh:datatype", "sh:in", "sh:xone"]],
    ["list", ["sh:node"]],
    ["only", []],
    ["nodeKind", []],
  ]);
});

test("constraints left out are recorded wherever they are written", () => {
  const { shapes } = model(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:node ex:S, ex:T ] ;
      sh:property [ sh:path ex:b ; sh:node ex:S, ex:Typo ] ;
      sh:property [ sh:path ex:c ; sh:or ( [ sh:node ex:S ; sh:class ex:C ] ex:T ) ] ;
      sh:property [ sh:path ex:d ;
        sh:property [ sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ; sh:node ex:S ; sh:pattern "x" ] ] .
    ex:T a sh:NodeShape ; sh:property [ sh:path ex:e ; sh:pattern "x" ] .`);
  const properties = shapes["S" as ShapeName]?.properties ?? [];
  assert.deepEqual(
    properties.map((each) => [each.value.kind, each.untyped]),
    [
      ["shape", ["sh:node"]],
      // The one that is not described is used, so that tsc reports it.
      ["undescribed", ["sh:node"]],
      // sh:pattern is on a property of ex:T, whose own doc comment names it.
      ["union", ["sh:class"]],
      ["list", ["sh:pattern"]],
    ],
  );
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
  const [a, ...rest] = shapes["S" as ShapeName]?.properties ?? [];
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
    shapes["S" as ShapeName]?.properties.map((each) => [each.value.kind, each.untyped]),
    [
      ["term", ["sh:nodeKind"]],
      ["nodeKind", []],
      ["list", []],
      ["union", ["sh:minCount"]],
    ],
  );
  // The counts on the members of a list are the list's own.
  const list = shapes["S" as ShapeName]?.properties[2]?.value;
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
    shapes["S" as ShapeName]?.properties.map((each) => [each.name, each.value, each.untyped]),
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
  const properties = shapes["S" as ShapeName]?.properties ?? [];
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
    shapes["S" as ShapeName]?.properties.map((each) => [each.name, each.value, each.untyped]),
    [
      ["one", { kind: "shape", name: "S" }, []],
      ["none", { kind: "nodeKind", of: ["NamedNode", "BlankNode"] }, []],
      ["two", { kind: "nodeKind", of: ["NamedNode", "BlankNode"] }, []],
      // sh:nodeKind narrows what the class leaves open.
      ["named", { kind: "nodeKind", of: ["NamedNode"] }, []],
      ["blank", { kind: "nodeKind", of: ["BlankNode"] }, []],
      ["neither", { kind: "nodeKind", of: [] }, []],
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
  const targets = (name: string) => shapes[name as ShapeName]?.targetClasses;
  assert.deepEqual(targets("Person"), ["http://example.org/Person"]);
  assert.deepEqual(targets("Group"), ["http://example.org/Group"]);
  assert.deepEqual(Object.keys(shapes), ["Person", "Group", "Team"]);
  assert.deepEqual(
    shapes["Team" as ShapeName]?.properties.map((each) => each.value),
    [
      { kind: "shape", name: "Person" },
      { kind: "shape", name: "Group" },
      { kind: "nodeKind", of: ["NamedNode", "BlankNode"] },
    ],
  );
});

test("a class is an IRI, so a literal that spells one names no class", () => {
  const { shapes } = model(`
    ex:Person a sh:NodeShape ; sh:targetClass ex:PersonClass, "http://example.org/Other" .
    ex:Team a sh:NodeShape ;
      sh:property [ sh:path ex:member ; sh:class ex:PersonClass ] ;
      sh:property [ sh:path ex:guest ; sh:class "http://example.org/PersonClass" ] .`);
  assert.deepEqual(shapes["Person" as ShapeName]?.targetClasses, [
    "http://example.org/PersonClass",
  ]);
  assert.deepEqual(
    shapes["Team" as ShapeName]?.properties.map((each) => each.value.kind),
    ["shape", "nodeKind"],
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
    shapes["S" as ShapeName]?.properties.map((each) => each.value),
    [
      { kind: "only", of: ["NamedNode"], value: s },
      {
        kind: "only",
        of: ["NamedNode"],
        value: { kind: "union", members: [s, { kind: "shape", name: "T" }] },
      },
      { kind: "only", of: ["NamedNode", "BlankNode"], value: s },
      { kind: "nodeKind", of: ["NamedNode"] },
    ],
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
  const [a, b, c, d] = shapes["S" as ShapeName]?.properties.map((each) => each.value) ?? [];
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
  const s = shapes["S" as ShapeName];
  assert.deepEqual(
    s?.properties.map((each) => each.path),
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
  assert.deepEqual(s?.skipped, ["anonymous property shape: no usable sh:path"]);
});

test("an RDF list in the shapes is read to its end, and one that loops is read once round", () => {
  const values = (turtle: ParsedTurtle) =>
    buildModel(turtle).shapes["S" as ShapeName]?.properties.map(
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
  const [p] = shapes["S" as ShapeName]?.properties ?? [];
  assert.ok(p?.value.kind === "inline");
  assert.deepEqual(p.value.shape.properties[0]?.value, { kind: "term" });
  assert.deepEqual(p.value.shape.properties[0]?.untyped, ["a constraint that refers to itself"]);
});

test("a property shape that two shapes share leads back to a named shape in whichever is declared first", () => {
  const friend = "ex:Friend sh:path ex:friend ; sh:node ex:B .";
  const a = "ex:A a sh:NodeShape ; sh:property ex:Friend .";
  const b = "ex:B a sh:NodeShape ; sh:property ex:Friend .";
  // A named constraint that contains itself, reached from two shapes, is still found out.
  const loop = `ex:Loop sh:or ( ex:Loop ex:B ) .
    ex:C a sh:NodeShape ; sh:property [ sh:path ex:c ; sh:node ex:D ; sh:or ( ex:Loop ) ] .
    ex:D a sh:NodeShape ; sh:property [ sh:path ex:d ; sh:or ( ex:Loop ) ] .`;
  for (const declared of [`${a} ${b}`, `${b} ${a}`]) {
    const { shapes } = model(`
      ${declared} ${friend} ${loop}`);
    const value = (shape: string) =>
      shapes[shape as ShapeName]?.properties.map((each) => each.value);
    assert.deepEqual(value("A"), [{ kind: "shape", name: "B" }], declared);
    assert.deepEqual(value("B"), [{ kind: "shape", name: "B" }], declared);
    const d = shapes["D" as ShapeName]?.properties[0];
    assert.deepEqual(
      [d?.value, d?.untyped],
      [
        { kind: "union", members: [{ kind: "term" }, { kind: "shape", name: "B" }] },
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
  const properties = shapes["S" as ShapeName]?.properties ?? [];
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
