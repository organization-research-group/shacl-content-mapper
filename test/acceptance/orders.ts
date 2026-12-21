// Shapes for cases the small fixture has no room for.

import assert from "node:assert/strict";
import test from "node:test";
import { Parser, Store } from "n3";
import { OrderShape } from "./orders.shapes.ttl";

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
