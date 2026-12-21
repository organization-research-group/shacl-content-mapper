// What a literal becomes in JavaScript, and the lexical form it must have
// to become it.

import type { Literal } from "@rdfjs/types";
import { booleanOf, numberOf } from "../ir.ts";
import type { Representation } from "../ir.ts";
import { describeTerm, type Fail } from "./errors.ts";

/**
 * Value of an `xsd:dateTime` literal. One without a timezone is read as UTC.
 * A `Date` cannot be frozen, and objects share it, so copy it before changing it.
 */
export type DateValue = Date;

/** Value of an `rdf:langString` literal. */
export interface LangString {
  readonly value: string;
  readonly language: string;
}

/** The value of a literal as its representation has it. Fails on a lexical form that is not valid. */
export function literalValue(term: Literal, as: Representation, fail: Fail): unknown {
  const invalid = (what: string) => fail(`${describeTerm(term)} is not a valid ${what}`);
  switch (as) {
    case "string":
      return term.value;
    case "integer":
    case "decimal":
    case "double":
      return numberOf(term.value, as) ?? invalid("number");
    case "boolean":
      return booleanOf(term.value) ?? invalid("boolean");
    case "dateTime":
    case "dateTimeStamp": {
      const date = dateTime(term.value, as === "dateTimeStamp");
      return date ?? invalid("date");
    }
    case "langString":
      return Object.freeze({ value: term.value, language: term.language } satisfies LangString);
    case "term":
      return term;
  }
}

/**
 * The lexical form of `xsd:dateTime`, except for what depends on another
 * field: the length of the month, and that 24:00:00 and 14:00 are the last
 * time of day and offset. The groups are year, month, day, hour, minute and
 * second, then the timezone, and the sign, hours and minutes of its offset.
 */
const DATE_TIME =
  /^(-?(?:[1-9]\d{3,}|0\d{3}))-(\d\d)-(\d\d)T([01]\d|2[0-4]):([0-5]\d):([0-5]\d(?:\.\d+)?)(Z|([+-])(0\d|1[0-4]):([0-5]\d))?$/;

/**
 * The instant an `xsd:dateTime` names, if it is a valid one. Without a
 * timezone it is read as UTC, so the result does not depend on the machine.
 */
function dateTime(lexical: string, zoneRequired: boolean): Date | undefined {
  const match = DATE_TIME.exec(lexical);
  if (!match || (zoneRequired && match[7] === undefined)) return undefined;
  // The groups of the offset are missing when the timezone is Z, or left out.
  const number = (group: number) => Number(match[group] ?? 0);
  const [month, day, hour, minute, second] = [
    number(2),
    number(3),
    number(4),
    number(5),
    number(6),
  ];
  const offset = (number(9) * 60 + number(10)) * (match[8] === "-" ? -1 : 1);

  const date = new Date(0);
  date.setUTCFullYear(number(1), month - 1, day);
  // A month or day that does not exist rolls over into the next one.
  const exists = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  date.setUTCHours(hour, minute - offset, 0, Math.round(second * 1000));
  const inRange = (hour < 24 || minute + second === 0) && Math.abs(offset) <= 14 * 60;
  return exists && inRange && !Number.isNaN(date.getTime()) ? date : undefined;
}
