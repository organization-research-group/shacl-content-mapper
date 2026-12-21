import assert from "node:assert/strict";
import test from "node:test";
import type { Term } from "@rdfjs/types";
import { DataFactory } from "n3";
import { parseTurtle } from "../src/compile/turtle.ts";
import { EX, parse } from "./helpers.ts";

const { namedNode } = DataFactory;

const source = `@prefix ex: <${EX}> .
PREFIX sh: <http://www.w3.org/ns/shacl#>
# é ☕ comment
ex:Book a sh:NodeShape ;
    sh:property ex:Title , [ sh:path ex:date ] ;
    sh:or ( ex:A [ sh:datatype ex:x ] ) .
<${EX}Title>
    sh:path ex:title ; sh:name "tïtle" .
`;

test("a named node is located where it is a statement's subject", () => {
  const turtle = parse(source);
  const at = (iri: string) => {
    const range = turtle.nodeRange(namedNode(iri));
    return range && source.slice(range.start, range.end);
  };
  assert.equal(at(`${EX}Book`), "ex:Book");
  assert.equal(at(`${EX}Title`), `<${EX}Title>`);
  assert.equal(at(`${EX}A`), undefined, "only mentioned, never a subject");
});

test("the object of a triple is located, including a blank node's opening bracket", () => {
  const turtle = parse(source);
  const SH = "http://www.w3.org/ns/shacl#";
  const book = namedNode(`${EX}Book`);
  const texts = turtle.store.getObjects(book, namedNode(`${SH}property`), null).map((object) => {
    const range = turtle.objectRange(book, `${SH}property`, object);
    return range && source.slice(range.start, range.end);
  });
  assert.deepEqual(texts.sort(), ["[", "ex:Title"]);

  const title = namedNode(`${EX}Title`);
  const path = turtle.objectRange(title, `${SH}path`, namedNode(`${EX}title`));
  assert.equal(path && source.slice(path.start, path.end), "ex:title");
});

test("an object that no token stands for has no location, and not that of the token before it", () => {
  const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
  const text = `@prefix ex: <${EX}> .\nex:s ex:empty () ; ex:list ( ex:a () ) , ex:b .\n`;
  const turtle = parse(text);
  const s = namedNode(`${EX}s`);
  const nil = namedNode(`${RDF}nil`);
  const at = (subject: Term, predicate: string, object: Term) => {
    const range = turtle.objectRange(subject, predicate, object);
    return range && text.slice(range.start, range.end);
  };
  // `()` is rdf:nil, written with no term. The predicate before it is not where it is.
  assert.equal(at(s, `${EX}empty`, nil), undefined);
  // Members and what follows a list are still found.
  assert.equal(at(s, `${EX}list`, namedNode(`${EX}b`)), "ex:b");
  const [head] = turtle.store.getSubjects(namedNode(`${RDF}first`), namedNode(`${EX}a`), null);
  assert.ok(head);
  assert.equal(at(head, `${RDF}first`, namedNode(`${EX}a`)), "ex:a");
  const [second] = turtle.store.getObjects(head, namedNode(`${RDF}rest`), null);
  assert.ok(second);
  assert.equal(at(second, `${RDF}first`, nil), undefined);
  // The end of a list is not written either.
  assert.equal(at(second, `${RDF}rest`, nil), undefined);
});

test("each object is located at its own token, whatever is written before or after it", () => {
  const text = `@prefix ex: <${EX}> .
ex:s ex:one ("apple") ;
  ex:two ( "a" "b" ) ;
  ex:mixed ( "c" ex:d 5 "e"@en "6"^^ex:t true "f" ( "g" ) "h" [ ex:in "i" ; ex:of [ ] ] ex:j () ex:k ) ;
  ex:after [ ex:q [ ] ] , ex:l , "m" , () , ex:n .
`;
  const turtle = parse(text);
  // Every triple whose object is not a blank node, as the object is written. `-` where it is not.
  const written = turtle.store
    .getQuads(null, null, null, null)
    .filter(({ object }) => object.termType !== "BlankNode")
    .map(({ subject, predicate, object }) => {
      const range = turtle.objectRange(subject, predicate.value, object);
      const local = (iri: string) =>
        iri.slice(Math.max(iri.lastIndexOf("#"), iri.lastIndexOf("/")) + 1);
      const term = object.termType === "Literal" ? `"${object.value}"` : local(object.value);
      return `${local(predicate.value)} ${term} ${range ? text.slice(range.start, range.end) : "-"}`;
    });
  assert.deepEqual(
    written.sort(),
    [
      // A literal waits for the token after it, which may be a term itself.
      `first "5" 5`,
      `first "6" "6"`,
      `first "a" "a"`,
      `first "apple" "apple"`,
      `first "b" "b"`,
      `first "c" "c"`,
      `first "e" "e"`,
      `first "f" "f"`,
      `first "g" "g"`,
      `first "h" "h"`,
      `first "true" true`,
      "first d ex:d",
      "first j ex:j",
      "first k ex:k",
      // `()` among the members of a list, and as an object of its own.
      "first nil -",
      "after l ex:l",
      `after "m" "m"`,
      "after n ex:n",
      "after nil -",
      `in "i" "i"`,
      // The end of each list.
      ...Array<string>(4).fill("rest nil -"),
    ].sort(),
  );
});

test("a triple written more than once is located where it is first written", () => {
  const text = `@prefix ex: <${EX}> .\nex:s ex:p ex:o , "x" , <${EX}o> , 'x' .\nex:s ex:p ex:o .\n`;
  const turtle = parse(text);
  const s = namedNode(`${EX}s`);
  const ranges = turtle.store
    .getObjects(s, namedNode(`${EX}p`), null)
    .map((object) => turtle.objectRange(s, `${EX}p`, object));
  assert.deepEqual(
    ranges.map((range) => range && text.slice(range.start, range.end)),
    ["ex:o", `"x"`],
  );
  assert.deepEqual(
    ranges.map((range) => range?.start),
    [text.indexOf("ex:o"), text.indexOf(`"x"`)],
  );
});

test("a literal written over several lines is located from its first quote to its last", () => {
  for (const eol of ["\n", "\r\n", "\r"]) {
    const long = `"""one${eol}two${eol}${eol}  three"""`;
    const text = `@prefix ex: <${EX}> .${eol}ex:s ex:p ${long} ;${eol}  ex:q ${long}@en , 'x' .${eol}`;
    const turtle = parse(text);
    const s = namedNode(`${EX}s`);
    const at = (predicate: string) =>
      turtle.store.getObjects(s, namedNode(EX + predicate), null).map((object) => {
        const range = turtle.objectRange(s, EX + predicate, object);
        assert.ok(range, predicate);
        assert.ok(range.end > range.start, `${predicate}: ${range.start} to ${range.end}`);
        return text.slice(range.start, range.end);
      });
    assert.deepEqual(at("p"), [long], JSON.stringify(eol));
    // What follows it on its last line is still where it is.
    assert.deepEqual(at("q"), [long, "'x'"], JSON.stringify(eol));
  }
});

test("a grammar error at a literal written over several lines is located at all of it", () => {
  const long = `"""c\nd"""`;
  const text = `<${EX}s> <${EX}p> """a\nb""" ${long} .\n`;
  const result = parseTurtle(text);
  assert.ok(!result.ok);
  assert.equal(text.slice(result.error.range.start, result.error.range.end), long);
});

test("a grammar error is located at its token, a lexer error at its line", () => {
  const located = (text: string) => {
    const result = parseTurtle(text);
    assert.ok(!result.ok);
    return [result.error.message, text.slice(result.error.range.start, result.error.range.end)];
  };
  assert.deepEqual(located(`<${EX}s> <${EX}p> nope:thing .`), [
    `Undefined prefix "nope:" on line 1.`,
    "nope:thing",
  ]);
  const secondLine = `<${EX}s> <${EX}p> ??? .\n`;
  assert.deepEqual(located(`<${EX}s> <${EX}p> "ok" .\n${secondLine}`), [
    `Unexpected "???" on line 2.`,
    secondLine,
  ]);
});
