import assert from "node:assert/strict";
import test from "node:test";
import { DataFactory } from "n3";
import { parseTurtle, type ParsedTurtle } from "../src/turtle.ts";

const { namedNode } = DataFactory;
const EX = "http://example.org/";

const source = `@prefix ex: <${EX}> .
PREFIX sh: <http://www.w3.org/ns/shacl#>
# é ☕ comment
ex:Book a sh:NodeShape ;
    sh:property ex:Title , [ sh:path ex:date ] ;
    sh:or ( ex:A [ sh:datatype ex:x ] ) .
<${EX}Title>
    sh:path ex:title ; sh:name "tïtle" .
`;

function parse(text: string): ParsedTurtle {
  const result = parseTurtle(text);
  assert.ok(result.ok);
  return result.turtle;
}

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
