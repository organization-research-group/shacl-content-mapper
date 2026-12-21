// What an application does with the small fixture. `acceptance.test.ts`
// type-checks this file through the mapper and runs it through the loader,
// so each value is seen with the type the shapes file gives it.

import assert from "node:assert/strict";
import test from "node:test";
import { Parser, Store } from "n3";
import { WidgetShape } from "../fixtures/small.shapes.ttl";

const EX = "http://example.org/";
const data = (turtle: string) => new Store(new Parser().parse(`@prefix ex: <${EX}> .\n${turtle}`));
const labelled = (widgets: readonly WidgetShape[], label: string): WidgetShape => {
  const found = widgets.find((widget) => widget.label === label);
  assert.ok(found, label);
  return found;
};

test("a widget has its maker, its origin and its steps in order", () => {
  const store = data(`
    ex:w a ex:Widget ; ex:label "gear" ; ex:status "final" ; ex:maker ex:m ;
      ex:origin [ ex:country "NL" ] ; ex:steps ( "cut" "polish" "cut" ) .
    ex:m a ex:Maker ; ex:name "Ada" .`);
  const widget = WidgetShape.from(store, `${EX}w`);
  // The shape's pattern asks for a capital letter. Patterns are not checked.
  const label: string = widget.label;
  assert.equal(label, "gear");
  const status: "draft" | "final" = widget.status;
  assert.equal(status, "final");

  const name: string | undefined = widget.maker?.fullName;
  assert.equal(name, "Ada");
  // The same name by the path from the widget.
  assert.equal(widget.makerName, name);

  const country: string | undefined = widget.origin?.country;
  assert.equal(country, "NL");
  assert.equal(widget.origin?.$shape, null);

  const steps: readonly string[] | undefined = widget.steps;
  assert.deepEqual(steps, ["cut", "polish", "cut"]);
});

test("a part leads back to the same object, beside a widget that is no part of it", () => {
  const widgets = WidgetShape.all(
    data(`
      ex:gear a ex:Widget ; ex:label "Gear" ; ex:status "final" ; ex:part ex:tooth .
      ex:tooth a ex:Widget ; ex:label "Tooth" ; ex:status "draft" .
      ex:bolt a ex:Widget ; ex:label "Bolt" ; ex:status "final" .`),
  );
  assert.equal(widgets.length, 3);
  const gear = labelled(widgets, "Gear");
  const tooth = labelled(widgets, "Tooth");
  const bolt = labelled(widgets, "Bolt");
  assert.deepEqual(gear.part, [tooth]);
  assert.equal(gear.part[0], tooth);
  assert.equal(tooth.partOf[0], gear);
  assert.equal(gear.part[0]?.partOf[0]?.part[0], tooth);
  assert.deepEqual([bolt.part, bolt.partOf], [[], []]);
});

test("a maker with no name fails the widgets it made and no other, until it has one", () => {
  const store = data(`
    ex:a a ex:Widget ; ex:label "A" ; ex:status "final" ; ex:maker ex:m .
    ex:b a ex:Widget ; ex:label "B" ; ex:status "final" ; ex:maker ex:m .
    ex:c a ex:Widget ; ex:label "C" ; ex:status "final" .
    ex:m a ex:Maker .`);
  const { values, errors } = WidgetShape.safeAll(store);
  assert.deepEqual(
    values.map((widget) => widget.label),
    ["C"],
  );
  assert.deepEqual(errors.map((error) => error.root.value).sort(), [`${EX}a`, `${EX}b`]);
  for (const error of errors) {
    assert.deepEqual(
      [error.shape, error.node.value, error.path],
      ["MakerShape", `${EX}m`, ["maker", "fullName"]],
    );
  }
  assert.throws(() => WidgetShape.all(store), /MakerShape\.fullName of <.*m>/);

  store.addQuads(new Parser().parse(`<${EX}m> <${EX}name> "Ada" .`));
  const repaired = WidgetShape.all(store);
  assert.deepEqual(
    ["A", "B", "C"].map((label) => labelled(repaired, label).maker?.fullName),
    ["Ada", "Ada", undefined],
  );
  assert.equal(labelled(repaired, "A").maker, labelled(repaired, "B").maker);
});
