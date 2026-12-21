// Classes with subclasses, which the data declares.

import assert from "node:assert/strict";
import test from "node:test";
import { Parser, Store } from "n3";
import { BoxShape, GearShape, PartShape } from "./gears.shapes.ttl";

const EX = "http://example.org/";
const store = new Store(
  new Parser().parse(`
    @prefix ex: <${EX}> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
    ex:Gear rdfs:subClassOf ex:Part .
    ex:bolt a ex:Part ; ex:label "Bolt" .
    ex:cog a ex:Gear ; ex:label "Cog" ; ex:teeth 12 .
    ex:box a ex:Box ; ex:holds ex:bolt, ex:cog .`),
);
const labels = (parts: readonly { label: string }[]) => parts.map((part) => part.label).sort();

test("the instances of a class include those of its subclasses", () => {
  assert.deepEqual(labels(PartShape.all(store)), ["Bolt", "Cog"]);
  assert.deepEqual(labels(GearShape.all(store)), ["Cog"]);
});

test("a union gives a node the shape of its own class before that of a class above it", () => {
  const [box] = BoxShape.all(store);
  assert.ok(box);
  const described = box.holds.map((part) =>
    // Only a gear has teeth, which the type knows once $shape is checked.
    part.$shape === "GearShape" ? `${part.label}, ${part.teeth} teeth` : part.label,
  );
  assert.deepEqual(described.sort(), ["Bolt", "Cog, 12 teeth"]);
});
