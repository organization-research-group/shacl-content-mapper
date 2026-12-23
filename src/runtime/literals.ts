// Convert RDF literals to JavaScript values and check their lexical forms.

import type { Literal } from "@rdfjs/types";
import { booleanOf, numberOf } from "../ir.ts";
import type { Representation } from "../ir.ts";
import { describeTerm, type Fail } from "./errors.ts";

/**
 * `xsd:dateTime` and `xsd:dateTimeStamp` map to `Date`. A missing timezone
 * on `xsd:dateTime` means UTC. Copy a date before mutating it because
 * multiple roots can share the containing object.
 */
export type DateValue = Date;

/** Value of an `rdf:langString` literal. */
export interface LangString {
  readonly value: string;
  readonly language: string;
}

/** Convert a literal after the caller has checked its datatype. */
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
 * Groups 1–6 capture year through seconds. Group 7 captures the timezone,
 * and groups 8–10 capture the sign, hours and minutes of a numeric offset.
 * `dateTime` checks month lengths, midnight and the ±14:00 offset limit.
 */
const DATE_TIME =
  /^(-?(?:[1-9]\d{3,}|0\d{3}))-(\d\d)-(\d\d)T([01]\d|2[0-4]):([0-5]\d):([0-5]\d(?:\.\d+)?)(Z|([+-])(0\d|1[0-4]):([0-5]\d))?$/;

/** Use UTC for an absent timezone, unless the datatype requires an explicit zone. */
function dateTime(lexical: string, zoneRequired: boolean): Date | undefined {
  const match = DATE_TIME.exec(lexical);
  if (!match || (zoneRequired && match[7] === undefined)) return undefined;
  // The offset groups are absent for `Z` and for dates without a timezone.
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
  // Detect invalid dates such as February 30 by checking for calendar rollover.
  const exists = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  date.setUTCHours(hour, minute - offset, 0, Math.round(second * 1000));
  const inRange = (hour < 24 || minute + second === 0) && Math.abs(offset) <= 14 * 60;
  return exists && inRange && !Number.isNaN(date.getTime()) ? date : undefined;
}
