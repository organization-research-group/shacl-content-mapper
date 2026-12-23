import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { transformShapes } from "../src/compile/transform.ts";
import { PREFIXES } from "./helpers.ts";

/** What the shapes in a snippet become. A test that checks offsets passes its whole source to `transformShapes`. */
const transformed = (body: string) => transformShapes(PREFIXES + body);

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("types follow the SHACL constraints", () => {
  const { text } = transformShapes(fixture("small.shapes.ttl"));
  const expected = [
    `readonly label: string;`, // minCount 1, maxCount 1
    `readonly weight: number | undefined;`, // maxCount 1 only
    `readonly tag: readonly $rt.LangString[];`, // no maxCount
    `readonly status: "draft" | "final";`, // sh:in
    `readonly size: number | string | undefined;`, // sh:or of datatypes
    `readonly maker: MakerShape | undefined;`, // sh:class with exactly one shape targeting it
    `readonly part: readonly WidgetShape[];`, // recursive sh:node
    `readonly country: string;`, // inside the inline anonymous shape
    `readonly homepage: readonly $rt.IRI[];`, // name collision -> path local names
    `readonly docs: readonly $rt.IRI[];`,
    `readonly fullName: string;`, // sh:name "Full name"
    `readonly "ex:alias": readonly string[];`, // same local name -> predicates as written
    `readonly "alt:alias": readonly string[];`,
    `readonly "http://example.org/other/alias": readonly string[];`,
    `readonly partOf: readonly WidgetShape[];`, // inverse path, named by sh:name
    `readonly makerName: string | undefined;`, // sequence path
    `readonly steps: readonly string[] | undefined;`, // RDF list of literals
    `readonly makers: readonly MakerShape[] | undefined;`, // RDF list of nodes
    `/** (<http://example.org/maker> / <http://example.org/name>) */`,
    `// Skipped: anonymous property shape: a path that is not a single predicate needs sh:name`,
    `Not expressed in this type: sh:pattern`,
    `export declare const WidgetShape: $rt.Shape<WidgetShape>;`,
  ];
  for (const line of expected) assert.ok(text.includes(line), `missing: ${line}\n\n${text}`);
});

test("a number in sh:in is a literal type only when it is finite", () => {
  const { text } = transformed(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:finite ; sh:in ( 1 -2.5 "1e3"^^xsd:double "+07"^^xsd:integer ) ] ;
      sh:property [ sh:path ex:limit ; sh:in ( "INF"^^xsd:double "-INF"^^xsd:double "NaN"^^xsd:double "1e999"^^xsd:double 0 ) ] ;
      sh:property [ sh:path ex:wrong ; sh:in ( "seven"^^xsd:integer ) ] .`);
  assert.ok(text.includes("readonly finite: readonly (1 | -2.5 | 1000 | 7)[];"), text);
  assert.ok(text.includes("readonly limit: readonly (number | 0)[];"), text);
  assert.ok(text.includes("readonly wrong: readonly (number)[];"), text);
});

test("a boolean in sh:in is a literal type only when its lexical form is valid", () => {
  const { text } = transformed(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:written ; sh:in ( true false ) ] ;
      sh:property [ sh:path ex:digits ; sh:in ( "1"^^xsd:boolean "0"^^xsd:boolean ) ] ;
      sh:property [ sh:path ex:on ; sh:in ( true "1"^^xsd:boolean ) ] ;
      sh:property [ sh:path ex:wrong ; sh:in ( "yes"^^xsd:boolean ) ] ;
      sh:property [ sh:path ex:mixed ; sh:in ( "TRUE"^^xsd:boolean false ) ] .`);
  assert.ok(text.includes("readonly written: readonly (true | false)[];"), text);
  assert.ok(text.includes("readonly digits: readonly (true | false)[];"), text);
  assert.ok(text.includes("readonly on: readonly (true)[];"), text);
  // Not `false`: the runtime gives no value for it at all.
  assert.ok(text.includes("readonly wrong: readonly (boolean)[];"), text);
  assert.ok(text.includes("readonly mixed: readonly (boolean | false)[];"), text);
});

test("sh:description comes first in a property's doc comment", () => {
  const { text } = transformed(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:description "The first letter.\\nOf several. */" ; sh:pattern "a" ] ;
      sh:property [ sh:path ex:b ] .`);
  assert.ok(
    text.includes(
      "/** The first letter. Of several. *\\/. <http://example.org/a>. Not expressed in this type: sh:pattern */",
    ),
    text,
  );
  assert.ok(text.includes("/** <http://example.org/b> */"), text);
});

test("sh:nodeKind alone is typed by the kinds of term it allows", () => {
  const { text } = transformed(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:nodeKind sh:IRI ; sh:maxCount 1 ] ;
      sh:property [ sh:path ex:b ; sh:nodeKind sh:BlankNode ] ;
      sh:property [ sh:path ex:c ; sh:nodeKind sh:Literal ] ;
      sh:property [ sh:path ex:d ; sh:nodeKind sh:BlankNodeOrIRI ] ;
      sh:property [ sh:path ex:e ; sh:nodeKind sh:IRIOrLiteral ; sh:maxCount 1 ] ;
      sh:property [ sh:path ex:f ; sh:nodeKind sh:BlankNodeOrLiteral ] ;
      sh:property [ sh:path ex:g ; sh:nodeKind sh:BlankNode ; sh:node ex:S ] .`);
  for (const line of [
    "readonly a: $rt.IRI | undefined;",
    "readonly b: readonly $rt.BlankNode[];",
    "readonly c: readonly $rt.Literal[];",
    "readonly d: readonly ($rt.IRI | $rt.BlankNode)[];",
    "readonly e: $rt.IRI | $rt.Literal | undefined;",
    "readonly f: readonly ($rt.BlankNode | $rt.Literal)[];",
    // Beside sh:node the kind is checked, and the type is the shape's.
    "readonly g: readonly S[];",
  ])
    assert.ok(text.includes(line), `missing: ${line}\n\n${text}`);
});

test("sh:class with no one shape is an IRI or a blank node, unless a node kind says which", () => {
  const { text } = transformed(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:a ; sh:class ex:C ; sh:maxCount 1 ] ;
      sh:property [ sh:path ex:b ; sh:class ex:C ] ;
      sh:property [ sh:path ex:c ; sh:class ex:C ; sh:nodeKind sh:IRI ] ;
      sh:property [ sh:path ex:d ; sh:class ex:C ; sh:nodeKind sh:Literal ] .`);
  for (const line of [
    "readonly a: $rt.IRI | $rt.BlankNode | undefined;",
    "readonly b: readonly ($rt.IRI | $rt.BlankNode)[];",
    "readonly c: readonly $rt.IRI[];",
    "readonly d: readonly never[];",
  ])
    assert.ok(text.includes(line), `missing: ${line}\n\n${text}`);
});

test("a node kind or datatype that is not known is not taken for one that is", () => {
  const { text } = transformed(`
    ex:S a sh:NodeShape ;
      # Names that every JavaScript object answers to.
      sh:property [ sh:path ex:a ; sh:nodeKind sh:constructor ] ;
      sh:property [ sh:path ex:b ; sh:nodeKind sh:toString ; sh:node ex:S ] ;
      sh:property [ sh:path ex:c ; sh:datatype <constructor> ] ;
      sh:property [ sh:path ex:d ; sh:datatype <__proto__> ] ;
      # The right local name in another namespace.
      sh:property [ sh:path ex:e ; sh:nodeKind <http://www.w3.org/ns/shacX#IRI> ] ;
      sh:property [ sh:path ex:f ; sh:nodeKind ex:Literal ] .`);
  for (const line of [
    "/** <http://example.org/a>. Not expressed in this type: sh:nodeKind */\n  readonly a: readonly $rt.Term[];",
    "/** <http://example.org/b>. Not expressed in this type: sh:nodeKind */\n  readonly b: readonly S[];",
    "readonly c: readonly $rt.Literal[];",
    "readonly d: readonly $rt.Literal[];",
    "readonly e: readonly $rt.Term[];",
    "readonly f: readonly $rt.Term[];",
  ])
    assert.ok(text.includes(line), `missing: ${line}\n\n${text}`);
});

test("a list whose members have a minimum is a tuple with a first member", () => {
  const members = "sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first )";
  const { text } = transformed(`
    ex:S a sh:NodeShape ;
      sh:property [ sh:path ex:any ; sh:maxCount 1 ; sh:property [ ${members} ; sh:datatype xsd:string ; sh:maxCount 2 ] ] ;
      sh:property [ sh:path ex:some ; sh:maxCount 1 ; sh:property [ ${members} ; sh:datatype xsd:string ; sh:minCount 1 ] ] ;
      sh:property [ sh:path ex:either ; sh:minCount 1 ; sh:maxCount 1 ;
        sh:property [ ${members} ; sh:in ( "a" "b" ) ; sh:minCount 2 ] ] ;
      sh:property [ sh:path ex:each ; sh:property [ ${members} ; sh:node ex:S ; sh:minCount 1 ] ] .`);
  assert.ok(text.includes("readonly any: readonly string[] | undefined;"), text);
  assert.ok(text.includes("readonly some: readonly [string, ...string[]] | undefined;"), text);
  assert.ok(text.includes(`readonly either: readonly ["a" | "b", ...("a" | "b")[]];`), text);
  assert.ok(text.includes("readonly each: readonly (readonly [S, ...S[]])[];"), text);
  assert.doesNotMatch(text, /readonly readonly/);
});

test("shapes are exported in source order", () => {
  const { text } = transformShapes(fixture("org.shapes.ttl"));
  const names = [...text.matchAll(/^export interface (\w+)/gm)].map((match) => match[1]);
  assert.deepEqual(names.slice(0, 4), [
    "MeetingShape",
    "AcademicArticleShape",
    "ArticleShape",
    "BookShape",
  ]);
  assert.match(
    text,
    /readonly involved: readonly \(AcademicArticleShape \| ArticleShape \| .* \| PersonShape\)\[\];/,
  );
  // sh:nodeKind sh:IRI beside sh:node or sh:or leaves the type as it is.
  assert.ok(text.includes("readonly author: readonly PersonShape[];"));
  assert.ok(text.includes("readonly publisher: readonly (PublisherShape | JournalShape)[];"));
});

test("every mapping links an identifier to the token it came from", () => {
  for (const name of ["small.shapes.ttl", "org.shapes.ttl"]) {
    const source = fixture(name);
    const { text, mappings } = transformShapes(source);
    assert.ok(mappings && mappings.length > 0);
    let previousEnd = 0;
    for (const [virtualStart, virtualLength, originalStart, originalLength] of mappings) {
      assert.ok(virtualStart >= previousEnd, "segments are ordered and disjoint in virtual space");
      previousEnd = virtualStart + virtualLength;
      const identifier = text.slice(virtualStart, previousEnd);
      const token = source.slice(originalStart, originalStart + originalLength);
      // A property named by its predicate as written is a quoted key.
      assert.match(identifier, /^([\p{L}_$][\p{L}\p{N}_$]*|"[^"]+")$/u);
      // A prefixed name, an <IRI>, the opening bracket of a blank node, or an sh:name literal.
      assert.match(
        token,
        /^([\w-]*:[\w.:-]+|<[^>]*>|\[|"[^"]*")$/,
        `${identifier} -> ${JSON.stringify(token)}`,
      );
    }
    // Shape names map to their declaration; properties to the object of sh:path.
    const pairs = mappings.map(
      ([vs, vl, os, ol]) => `${text.slice(vs, vs + vl)} <- ${source.slice(os, os + ol)}`,
    );
    if (name === "small.shapes.ttl") {
      assert.ok(pairs.includes(`partOf <- "part of"`));
      assert.ok(pairs.includes(`"alt:alias" <- alt:alias`));
      assert.ok(
        pairs.includes(`"http://example.org/other/alias" <- <http://example.org/other/alias>`),
      );
    }
    if (name === "org.shapes.ttl") {
      assert.ok(pairs.includes("BookShape <- :BookShape"));
      assert.ok(pairs.includes("title <- dc:title"));
      assert.ok(pairs.includes("issuer <- bibo:issuer"));
      // Three property shapes have the path dc:isPartOf. Each property goes to its own.
      const subjects = (property: string) =>
        mappings
          .filter(([vs, vl]) => text.slice(vs, vs + vl) === property)
          .map(([, , os]) => source.slice(0, os).match(/^:\w+(?![^]*^:\w)/m)?.[0]);
      assert.deepEqual(new Set(subjects("inJournal")), new Set([":InJournal"]));
      assert.deepEqual(new Set(subjects("inIssue")), new Set([":InJournalIssue"]));
    }
  }
});

test("a reference to a shape the file does not describe is a name that cannot resolve", () => {
  const source = `@prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <http://example.org/> .
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:author ; sh:or ( ex:S ex:PersonShap ) ] .`;
  const { text, mappings, diagnostics } = transformShapes(source);
  assert.equal(diagnostics, undefined);
  assert.match(
    text,
    /readonly author: readonly \(S \| PersonShap_is_not_described_in_this_file\)\[\];/,
  );
  const pairs = mappings?.map(
    ([vs, vl, os, ol]) => `${text.slice(vs, vs + vl)} <- ${source.slice(os, os + ol)}`,
  );
  assert.ok(
    pairs?.includes("PersonShap_is_not_described_in_this_file <- ex:PersonShap"),
    pairs?.join("\n"),
  );
});

test("a constraint that did not decide the type is named in the doc comment", () => {
  const { text } = transformed(`
    ex:S a sh:NodeShape ; sh:property [ sh:path ex:p ; sh:node ex:S ; sh:class ex:C ; sh:minLength 1 ] .`);
  assert.ok(
    text.includes("/** <http://example.org/p>. Not expressed in this type: sh:minLength */"),
    text,
  );
});

test("a Turtle syntax error becomes a diagnostic at the offending token", () => {
  const source = `@prefix sh: <http://www.w3.org/ns/shacl#> .\n<http://example.org/S> a sh:NodeShape ;\n  sh:property [ sh:path nope:thing ] .\n`;
  const { text, diagnostics } = transformShapes(source);
  assert.equal(text, "export {};\n");
  assert.equal(diagnostics?.length, 1);
  const [diagnostic] = diagnostics!;
  assert.match(diagnostic!.messageText, /Undefined prefix "nope:"/);
  assert.equal(
    source.slice(diagnostic!.start, diagnostic!.start + diagnostic!.length),
    "nope:thing",
  );
});

test("a count that is not one becomes a diagnostic at its value", () => {
  const source = `@prefix sh: <http://www.w3.org/ns/shacl#> .\n# café ☕ 🧪\n<http://example.org/S> a sh:NodeShape ;\n  sh:property [ sh:path <http://example.org/p> ; sh:maxCount "one" ] .\n`;
  const { text, diagnostics, mappings } = transformShapes(source);
  assert.equal(text, "export {};\n");
  assert.equal(mappings, undefined);
  assert.equal(diagnostics?.length, 1);
  const [diagnostic] = diagnostics!;
  // Not the code of a syntax error.
  assert.equal(diagnostic!.code, 2);
  assert.equal(diagnostic!.messageText, `sh:maxCount "one" is not a non-negative integer (line 4)`);
  assert.equal(source.slice(diagnostic!.start, diagnostic!.start + diagnostic!.length), `"one"`);

  const [inBytes] = transformShapes(source, "utf-8").diagnostics!;
  assert.equal(
    Buffer.from(source, "utf8")
      .subarray(inBytes!.start, inBytes!.start + inBytes!.length)
      .toString("utf8"),
    `"one"`,
  );

  // A list has no token of its own. The diagnostic is at the property shape, not the top of the file.
  const [atShape] = transformShapes(source.replace(`"one"`, "( 1 )")).diagnostics!;
  assert.equal(atShape!.messageText, "sh:maxCount is a list, not a non-negative integer (line 4)");
  assert.equal(source.slice(atShape!.start, atShape!.start + atShape!.length), "[");
});

test("a literal written over several lines gives spans and diagnostics of its whole length", () => {
  const slice = (source: string, start: number, length: number, encoding: "utf-8" | "utf-16") =>
    encoding === "utf-16"
      ? source.slice(start, start + length)
      : Buffer.from(source, "utf8")
          .subarray(start, start + length)
          .toString("utf8");
  // A negative length is not a response that tsc accepts.
  const long = `"""é one\ntwo\n  three ☕"""`;
  for (const encoding of ["utf-16", "utf-8"] as const) {
    const count = `${PREFIXES}ex:S a sh:NodeShape ;\n  sh:property [ sh:path ex:p ; sh:maxCount ${long} ] .\n`;
    const [refused] = transformShapes(count, encoding).diagnostics ?? [];
    assert.ok(refused);
    assert.equal(slice(count, refused.start, refused.length, encoding), long);
    assert.equal(refused.messageText, `sh:maxCount ${long} is not a non-negative integer (line 7)`);

    const syntax = `${PREFIXES}ex:S a sh:NodeShape ; sh:name """a\nb""" ${long} .\n`;
    const [unparsed] = transformShapes(syntax, encoding).diagnostics ?? [];
    assert.ok(unparsed);
    assert.equal(slice(syntax, unparsed.start, unparsed.length, encoding), long);

    // The name of a property is mapped to where it is written, which here is a long string.
    const name = `"""na\nme"""`;
    const named = `${PREFIXES}ex:S a sh:NodeShape ;\n  sh:property [ sh:path ( ex:a ex:b ) ; sh:name ${name} ] .\n`;
    const { text, mappings } = transformShapes(named, encoding);
    assert.ok(mappings);
    for (const [vStart, vLength, oStart, oLength] of mappings) {
      assert.ok(vLength > 0 && oLength > 0, `${encoding}: ${[vStart, vLength, oStart, oLength]}`);
    }
    const spans = mappings.map(([, , oStart, oLength]) => slice(named, oStart, oLength, encoding));
    assert.ok(spans.includes(name), `${encoding}: ${JSON.stringify(spans)}`);
    assert.match(text, /readonly naMe: /);
  }
});

test("offsets are converted when the host asks for UTF-8", () => {
  const source = `@prefix sh: <http://www.w3.org/ns/shacl#> .\n# café ☕ 🧪\n<http://example.org/S> a sh:NodeShape ;\n  sh:property [ sh:path <http://example.org/p> ] .\n`;
  const utf16 = transformShapes(source, "utf-16").mappings!;
  const utf8 = transformShapes(source, "utf-8").mappings!;
  const bytes = Buffer.from(source, "utf8");
  utf16.forEach(([, , start, length], i) => {
    const [, , byteStart, byteLength] = utf8[i]!;
    assert.equal(
      bytes.subarray(byteStart, byteStart + byteLength).toString("utf8"),
      source.slice(start, start + length),
    );
  });
});

test("a file without shapes is an empty module", () => {
  assert.equal(
    transformShapes(`<http://example.org/a> <http://example.org/b> "c" .`).text,
    "export {};\n",
  );
});

test("a named union is a type with a shape object, both linked to where it is declared", () => {
  const source = `${PREFIXES}
    ex:ItemShape a sh:NodeShape ; rdfs:label "Item" ; sh:targetClass ex:Item ; sh:or ( ex:BookShape ex:BoxShape ) ; sh:not ex:BoxShape .
    ex:BookShape a sh:NodeShape ; sh:closed true .
    ex:BoxShape a sh:NodeShape ; sh:property [ sh:path ex:holds ; sh:node ex:ItemShape ] .
    ex:NoneShape a sh:NodeShape ; sh:or () .`;
  const { text, mappings = [] } = transformShapes(source);
  for (const line of [
    "/** Item. Targets <http://example.org/Item>. Not expressed in this type: sh:not */",
    "export type ItemShape = BookShape | BoxShape;",
    "export declare const ItemShape: $rt.Shape<ItemShape>;",
    "/** <http://example.org/BookShape>. Not expressed in this type: sh:closed */",
    "readonly holds: readonly ItemShape[];",
    "export type NoneShape = never;",
  ])
    assert.ok(text.includes(line), `missing: ${line}\n\n${text}`);
  const at = (from: number, length: number, of: string) => of.slice(from, from + length);
  const linked = mappings.filter(([start, length]) => at(start, length, text) === "ItemShape");
  assert.deepEqual(
    linked.map(([, , start, length]) => [at(start, length, source), start]),
    [
      ["ex:ItemShape", source.indexOf("ex:ItemShape")],
      ["ex:ItemShape", source.indexOf("ex:ItemShape")],
    ],
  );
});
