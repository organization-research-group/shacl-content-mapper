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
      ex:o a ex:Order ; ex:address [ ex:city "Delft" ; ex:contact [ ex:phone "015", "016" ] ] .
      ex:p a ex:Order .`),
  );
  assert.ok(order && bare);
  const city: string | undefined = order.address?.city;
  assert.equal(city, "Delft");
  const phones: readonly string[] | undefined = order.address?.contact?.phone;
  assert.deepEqual([...(phones ?? [])].sort(), ["015", "016"]);
  assert.equal(order.address?.$shape, null);
  assert.equal(bare.address, undefined);

  const broken = OrderShape.safeFrom(data(`ex:o ex:address [ ex:contact [] ] .`), `${EX}o`);
  assert.ok(!broken.success);
  assert.deepEqual(broken.errors[0].path, ["address", "city"]);
});
