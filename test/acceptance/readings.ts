// A union that is declared once, as a shape, and used by its name.

import assert from "node:assert/strict";
import test from "node:test";
import { Parser, Store } from "n3";
import { BookShape, MeetingShape, ReadingShape } from "./readings.shapes.ttl";

const EX = "http://example.org/";
const store = new Store(
  new Parser().parse(`
    @prefix ex: <${EX}> .
    ex:whole a ex:Book, ex:Reading ; ex:title "Whole" ; ex:cites ex:part .
    ex:partly a ex:Book ; ex:title "Partly" .
    ex:part a ex:Chapter, ex:Reading ; ex:number 3 ; ex:in ex:partly .
    ex:meeting a ex:Meeting ; ex:schedule ( ex:part [ a ex:Note ; ex:text "Lunch" ] ex:whole ) .
    ex:unknown a ex:Reading .`),
);

/** A kind of reading that is added to the shapes is a type error here until it has a case. */
function cite(reading: ReadingShape): string {
  switch (reading.$shape) {
    case "BookShape":
      return reading.title;
    case "ChapterShape":
      return `${reading.in.title}, chapter ${reading.number}`;
  }
}

test("a union is imported by name, as a type and as a shape", () => {
  const { values, errors } = ReadingShape.safeAll(store);
  assert.deepEqual(values.map(cite).sort(), ["Partly, chapter 3", "Whole"]);
  assert.deepEqual(
    errors.map(({ root, shape }) => [root.value, shape]),
    [[`${EX}unknown`, "ReadingShape"]],
  );
  assert.throws(() => ReadingShape.all(store), /ReadingShape of <.*unknown>/);

  const whole = ReadingShape.from(store, `${EX}whole`);
  assert.equal(cite(whole), "Whole");
  // @ts-expect-error: a chapter has no title, so a reading may not have one.
  assert.equal(whole.title, "Whole");
  assert.ok(!ReadingShape.safeFrom(store, `${EX}meeting`).success);
});

test("a property that refers to the union has its type, also in another union and in a list", () => {
  const [book] = BookShape.from(store, `${EX}whole`).cites;
  assert.equal(book && cite(book), "Partly, chapter 3");

  const [meeting] = MeetingShape.all(store);
  assert.deepEqual(
    meeting?.schedule.map((item) => (item.$shape === "NoteShape" ? item.text : cite(item))),
    ["Partly, chapter 3", "Lunch", "Whole"],
  );
});
