// Model -> virtual TypeScript module, with span mappings back into the Turtle.
//
// runtime.ts reads values according to the same model. Each `switch` here
// has a counterpart there, and both are exhaustive over the same union, so
// adding a case to the model breaks the build until both handle it.

import { booleanOf, IDENTIFIER, numberOf } from "../ir.ts";
import type {
  EnumValue,
  Model,
  NodeKind,
  Path,
  Property,
  Range,
  Representation,
  Shape,
  ValueType,
} from "../ir.ts";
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

export function emitTypes(model: Model): Emitted {
  const out = new Fragment();
  if (Object.keys(model.shapes).length === 0) return out.add("export {};\n").finish();
  out.add(`// Generated from SHACL shapes by shacl-content-mapper.\n`);
  out.add(`import type * as $rt from ${JSON.stringify(RUNTIME)};\n`);

  for (const shape of Object.values(model.shapes)) {
    const doc = [shape.label, ...shape.targetClasses.map((cls) => `Targets <${cls}>`)]
      .filter(Boolean)
      .join(". ");
    out
      .add(`\n/** ${docText(doc || `<${shape.iri}>`)} */\nexport interface `)
      .mapped(shape.name, shape.source);
    out.add(` {\n  readonly $shape: ${JSON.stringify(shape.name)};\n  readonly $node: $rt.Term;\n`);
    out.add(properties(shape, "  "));
    out
      .add(`}\nexport declare const `)
      .mapped(shape.name, shape.source)
      .add(`: $rt.Shape<${shape.name}>;\n`);
  }
  return out.finish();
}

function properties(shape: Shape, indent: string): Fragment {
  const out = new Fragment();
  for (const property of shape.properties) {
    out.add(`${indent}/** ${docText(propertyDoc(property))} */\n${indent}readonly `);
    out.mapped(propertyKey(property.name), property.source).add(`: `);
    out.add(withCardinality(property, typeOf(property.value, indent))).add(`;\n`);
  }
  for (const reason of shape.skipped) out.add(`${indent}// Skipped: ${reason}\n`);
  return out;
}

function propertyDoc({ path, untyped, description }: Property): string {
  const omitted = untyped.length > 0 ? `Not expressed in this type: ${untyped.join(", ")}` : "";
  // Each part ends in a full stop that joins it to the next.
  return [description?.trim().replace(/\.$/, ""), pathText(path), omitted]
    .filter(Boolean)
    .join(". ");
}

/** The path in SPARQL property path notation. */
function pathText(path: Path): string {
  switch (path.kind) {
    case "predicate":
      return `<${path.iri}>`;
    case "inverse":
      return `^${pathText(path.path)}`;
    case "sequence":
      return `(${path.paths.map(pathText).join(" / ")})`;
    case "alternative":
      return `(${path.paths.map(pathText).join(" | ")})`;
    case "zeroOrMore":
      return `${pathText(path.path)}*`;
    case "oneOrMore":
      return `${pathText(path.path)}+`;
    case "zeroOrOne":
      return `${pathText(path.path)}?`;
  }
}

function withCardinality({ cardinality, value }: Property, type: Fragment): Fragment {
  switch (cardinality.kind) {
    case "one":
      return type;
    case "optional":
      return type.add(" | undefined");
    case "many":
      return arrayOf(value, type);
  }
}

/** `readonly T[]`, with parentheses where the element type needs them. */
function arrayOf(element: ValueType, type: Fragment): Fragment {
  const compound = isCompound(element);
  return new Fragment()
    .add(compound ? "readonly (" : "readonly ")
    .add(type)
    .add(compound ? ")[]" : "[]");
}

/** `readonly [T, ...T[]]`. Adding a fragment copies it, so the one type is added twice. */
function nonEmptyArrayOf(element: ValueType, type: Fragment): Fragment {
  const compound = isCompound(element);
  return new Fragment()
    .add("readonly [")
    .add(type)
    .add(compound ? ", ...(" : ", ...")
    .add(type)
    .add(compound ? ")[]]" : "[]]");
}

function isCompound(type: ValueType): boolean {
  if (type.kind === "only") return isCompound(type.value);
  if (type.kind === "nodeKind") return type.of.length > 1;
  return type.kind === "union" || type.kind === "enum" || type.kind === "list";
}

function typeOf(value: ValueType, indent: string): Fragment {
  const out = new Fragment();
  switch (value.kind) {
    case "literal":
      return out.add(REPRESENTATION_TYPES[value.as]);
    case "nodeKind":
      return out.add(value.of.map((each) => NODE_KIND_TYPES[each]).join(" | ") || "never");
    case "only":
      // The type has no way to say what kind of term a node is.
      return typeOf(value.value, indent);
    case "term":
      return out.add("$rt.Term");
    case "shape":
      return out.add(value.name);
    case "inline":
      out.add(`{\n${indent}  readonly $shape: null;\n${indent}  readonly $node: $rt.Term;\n`);
      return out.add(properties(value.shape, `${indent}  `)).add(`${indent}}`);
    case "undescribed":
      // Shape names have no underscore after the first character, so this
      // name never resolves, and TypeScript reports it at the reference.
      return out.mapped(`${value.name}_is_not_described_in_this_file`, value.source);
    case "list": {
      const member = typeOf(value.member, indent);
      // With a member required, the list has a first one.
      return (value.min > 0 ? nonEmptyArrayOf : arrayOf)(value.member, member);
    }
    case "enum":
      return out.add([...new Set(value.values.map(enumType))].join(" | ") || "never");
    case "union":
      value.members.forEach((member, i) => out.add(i > 0 ? " | " : "").add(typeOf(member, indent)));
      return value.members.length > 0 ? out : out.add("never");
  }
}

const NODE_KIND_TYPES: Record<NodeKind, string> = {
  NamedNode: "$rt.IRI",
  BlankNode: "$rt.BlankNode",
  Literal: "$rt.Literal",
};

const REPRESENTATION_TYPES: Record<Representation, string> = {
  string: "string",
  integer: "number",
  decimal: "number",
  double: "number",
  boolean: "boolean",
  dateTime: "$rt.DateValue",
  dateTimeStamp: "$rt.DateValue",
  langString: "$rt.LangString",
  term: "$rt.Literal",
};

function enumType(value: EnumValue): string {
  if (value.kind === "iri") return JSON.stringify(value.value);
  switch (value.as) {
    case "integer":
    case "decimal":
    case "double": {
      // The infinities and NaN have no literal type.
      const number = numberOf(value.value, value.as);
      return number !== undefined && Number.isFinite(number) ? String(number) : "number";
    }
    case "boolean":
      // One that is not valid has no literal type, and the runtime gives it no value.
      return String(booleanOf(value.value) ?? "boolean");
    case "string":
      return JSON.stringify(value.value);
    case "dateTime":
    case "dateTimeStamp":
    case "langString":
    case "term":
      // No literal type exists for these, so the enum widens to the representation.
      return REPRESENTATION_TYPES[value.as];
  }
}

export function propertyKey(name: string): string {
  return IDENTIFIER.test(name) ? name : JSON.stringify(name);
}

/** Makes text safe inside a one-line doc comment. */
export function docText(text: string): string {
  return text.replace(/\s+/g, " ").trim().replaceAll("*/", "*\\/");
}
