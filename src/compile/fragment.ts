// Generated text under construction, with the spans that link it back to the
// Turtle, and how keys and doc comments are written.

import { IDENTIFIER } from "../ir.ts";
import type { Range } from "../ir.ts";
import { SpanMapFeature, SpanMapKind, type SpanMapSegment } from "../protocol.ts";

/** Import specifier of the runtime types, as seen from the importing project. */
export const RUNTIME = "shacl-content-mapper/runtime";

// Rename is left out: `BookShape` and `:BookShape` are spelled differently,
// so a rename mapped back into the Turtle would corrupt it.
const NAVIGATION =
  SpanMapFeature.Hover |
  SpanMapFeature.Definition |
  SpanMapFeature.TypeDefinition |
  SpanMapFeature.Implementation |
  SpanMapFeature.References |
  SpanMapFeature.DocumentHighlights |
  SpanMapFeature.DocumentSymbols;

export interface Emitted {
  text: string;
  /** In UTF-16 offsets, ordered by virtual start. */
  mappings: SpanMapSegment[];
}

/** Text under construction, with the spans that link back to the Turtle. */
export class Fragment {
  text = "";
  private marks: { at: number; length: number; source: Range }[] = [];

  add(part: string | Fragment): this {
    if (typeof part !== "string") {
      for (const mark of part.marks) this.marks.push({ ...mark, at: mark.at + this.text.length });
      part = part.text;
    }
    this.text += part;
    return this;
  }

  /** Adds an identifier and links it to where it comes from in the Turtle. */
  mapped(identifier: string, source: Range | undefined): this {
    if (source) this.marks.push({ at: this.text.length, length: identifier.length, source });
    return this.add(identifier);
  }

  finish(): Emitted {
    return {
      text: this.text,
      mappings: this.marks.map(({ at, length, source }) => [
        at,
        length,
        source.start,
        source.end - source.start,
        SpanMapKind.Atom,
        NAVIGATION,
      ]),
    };
  }
}

/** A property name as a key of an object type: quoted unless it is an identifier. */
export function propertyKey(name: string): string {
  return IDENTIFIER.test(name) ? name : JSON.stringify(name);
}

/** Makes text safe inside a one-line doc comment. */
export function docText(text: string): string {
  return text.replace(/\s+/g, " ").trim().replaceAll("*/", "*\\/");
}
