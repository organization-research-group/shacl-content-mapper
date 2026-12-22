// Shapes for cases the small fixture has no room for.

import assert from "node:assert/strict";
import test from "node:test";
import { Parser, Store } from "n3";
import { InvoiceShape, OrderShape } from "./orders.shapes.ttl";

const EX = "http://example.org/";
const data = (turtle: string) => new Store(new Parser().parse(`@prefix ex: <${EX}> .\n${turtle}`));

test("a value described by nested properties has them as fields, at any depth", () => {
  const [order, bare] = OrderShape.all(
    data(`
      ex:o a ex:Order ; ex:lines ( "bolt" ) ;
        ex:address [ ex:city "Delft" ; ex:contact [ ex:phone "015", "016" ] ] .
      ex:p a ex:Order ; ex:lines ( "nut" ) .`),
  );
  assert.ok(order && bare);
  const city: string | undefined = order.address?.city;
  assert.equal(city, "Delft");
  const phones: readonly string[] | undefined = order.address?.contact?.phone;
  assert.deepEqual([...(phones ?? [])].sort(), ["015", "016"]);
  assert.equal(order.address?.$shape, null);
  assert.equal(bare.address, undefined);

  const broken = OrderShape.safeFrom(
    data(`ex:o ex:lines ( "bolt" ) ; ex:address [ ex:contact [] ] .`),
    `${EX}o`,
  );
  assert.ok(!broken.success);
  assert.deepEqual(broken.errors[0].path, ["address", "city"]);
});

test("a list with a required member has a first one, with no check for undefined", () => {
  const order = OrderShape.from(data(`ex:o ex:lines ( "bolt" "nut" "bolt" ) .`), `${EX}o`);
  // The tsconfig has noUncheckedIndexedAccess, so only a tuple gives a string here.
  const first: string = order.lines[0];
  const second: string | undefined = order.lines[1];
  assert.deepEqual([first, second, order.lines.length], ["bolt", "nut", 3]);

  const empty = OrderShape.safeFrom(data(`ex:o ex:lines () .`), `${EX}o`);
  assert.ok(!empty.success);
  assert.match(empty.errors[0].reason, /at least 1 distinct list member/);
});

test("safeFrom has an error for each value that does not fit, and from throws the first", () => {
  const store = data(`ex:o ex:lines ( 1 "nut" 2 ) ; ex:address [ ex:contact [ ex:phone 15 ] ] .`);
  const result = OrderShape.safeFrom(store, `${EX}o`);
  assert.ok(!result.success);
  assert.deepEqual(
    result.errors.map(({ path }) => path),
    [
      ["lines", 0],
      ["lines", 2],
      ["address", "city"],
      ["address", "contact", "phone"],
    ],
  );
  assert.throws(() => OrderShape.from(store, `${EX}o`), { message: result.errors[0].message });
});

test("a value typed by its node kind is told apart before it is used", () => {
  const note = (turtle: string): string | undefined => {
    const { note } = OrderShape.from(data(`ex:o ex:lines ( "bolt" ) ${turtle} .`), `${EX}o`);
    // An IRI is a string. A literal is the RDF/JS term.
    return typeof note === "string" ? `<${note}>` : note?.value;
  };
  assert.deepEqual(
    [note(`; ex:note ex:n`), note(`; ex:note "fragile"`), note("")],
    [`<${EX}n>`, "fragile", undefined],
  );
  assert.throws(
    () => note(`; ex:note []`),
    /OrderShape\.note of <.*o>: .* is not an IRI or a literal$/,
  );
});

test("an instance of a class that no shape targets is an IRI or a blank node", () => {
  const customer = (turtle: string) =>
    OrderShape.from(data(`ex:o ex:lines ( "bolt" ) ; ex:customer ${turtle} .`), `${EX}o`).customer;
  const named = customer("ex:ada . ex:ada a ex:Customer");
  // Only an IRI is a string, so this is checked before it is used as one.
  const iri: string | undefined = typeof named === "string" ? named : undefined;
  assert.equal(iri, `${EX}ada`);
  const blank = customer("[ a ex:Customer ]");
  assert.ok(typeof blank === "object");
  assert.equal(blank.termType, "BlankNode");
  assert.throws(
    () => customer("ex:ada"),
    /<.*ada> is not an instance of <.*Customer>, and has no type$/,
  );
});

test("sh:class on a shape is asked of a node that is given, which need not be a target", () => {
  const store = data(`ex:i a ex:Invoice ; ex:total 3 . ex:o a ex:Order ; ex:total 3 .`);
  assert.equal(InvoiceShape.from(store, `${EX}i`).total, 3);
  const order = InvoiceShape.safeFrom(store, `${EX}o`);
  assert.ok(!order.success);
  assert.deepEqual([order.errors[0].path, order.errors[0].shape], [[], "InvoiceShape"]);
  assert.deepEqual(InvoiceShape.all(store), []);
});
