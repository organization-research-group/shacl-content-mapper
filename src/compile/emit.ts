// Model -> virtual TypeScript module, with span mappings back into the Turtle.
//
// runtime/mapping.ts reads values according to the same model. Each `switch`
// here has a counterpart there, and both are exhaustive over the same union,
// so adding a case to the model breaks the build until both handle it.

import { booleanOf, numberOf } from "../ir.ts";
import type {
  EnumValue,
  Model,
  NodeKind,
  Path,
  Property,
  Representation,
  Shape,
  ValueType,
} from "../ir.ts";
import { docText, Fragment, propertyKey, RUNTIME, type Emitted } from "./fragment.ts";

export function emitTypes(model: Model): Emitted {
  const out = new Fragment();
  if (Object.keys(model.shapes).length === 0) return out.add("export {};\n").finish();
  out.add(`// Generated from SHACL shapes by shacl-content-mapper.\n`);
  out.add(`import type * as $rt from ${JSON.stringify(RUNTIME)};\n`);

  for (const shape of Object.values(model.shapes)) {
    const doc = [
      shape.label ?? (shape.targetClasses.length === 0 && `<${shape.iri}>`),
      ...shape.targetClasses.map((cls) => `Targets <${cls}>`),
      omissions(shape),
    ]
      .filter(Boolean)
      .join(". ");
    out.add(`\n/** ${docText(doc)} */\nexport `);
    if (shape.kind === "union") {
      out.add("type ").mapped(shape.name, shape.source).add(" = ");
      out.add(typeOf(shape.value, "")).add(";\n");
    } else {
      out.add("interface ").mapped(shape.name, shape.source);
      out.add(` {\n  readonly $shape: ${JSON.stringify(shape.name)};\n`);
      out.add(`  readonly $node: $rt.Term;\n`).add(properties(shape, "  ")).add("}\n");
    }
    out
      .add(`export declare const `)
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

function propertyDoc(property: Property): string {
  // Each part ends in a full stop that joins it to the next.
  return [
    property.description?.trim().replace(/\.$/, ""),
    pathText(property.path),
    omissions(property),
  ]
    .filter(Boolean)
    .join(". ");
}

const omissions = ({ untyped }: { untyped: readonly string[] }) =>
  untyped.length > 0 ? `Not expressed in this type: ${untyped.join(", ")}` : "";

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
  if (type.kind === "only" || type.kind === "instance") return isCompound(type.value);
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
    case "instance":
      // The type has no way to say what kind of term a node is, or of what class.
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
