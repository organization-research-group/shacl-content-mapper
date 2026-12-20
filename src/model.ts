// SHACL shapes graph -> model. The only place that interprets SHACL.

import { DataFactory } from "n3";
import type { Term } from "@rdfjs/types";
import type {
  Cardinality,
  EnumValue,
  Model,
  NamedShape,
  Property,
  Representation,
  Shape,
  ShapeName,
  ValueType,
} from "./ir.ts";
import type { ParsedTurtle } from "./turtle.ts";

const SH = "http://www.w3.org/ns/shacl#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const XSD = "http://www.w3.org/2001/XMLSchema#";

const REPRESENTATIONS: Record<string, Representation> = {
  [RDF + "langString"]: "langString",
  [XSD + "string"]: "string",
  [XSD + "anyURI"]: "string",
  [XSD + "boolean"]: "boolean",
  [XSD + "dateTime"]: "date",
  [XSD + "dateTimeStamp"]: "date",
  ...Object.fromEntries(
    [
      "integer",
      "int",
      "long",
      "short",
      "nonNegativeInteger",
      "positiveInteger",
      "decimal",
      "double",
      "float",
    ].map((type) => [XSD + type, "number"]),
  ),
};
const representation = (datatype: string): Representation => REPRESENTATIONS[datatype] ?? "term";

/** Property-shape predicates the type accounts for. */
const TYPED = [
  "path",
  "name",
  "datatype",
  "nodeKind",
  "node",
  "class",
  "or",
  "xone",
  "in",
  "minCount",
  "maxCount",
];
/** Predicates that constrain nothing. */
const INERT = [
  "description",
  "order",
  "group",
  "message",
  "severity",
  "defaultValue",
  "deactivated",
];
const UNREPORTED = new Set([...TYPED, ...INERT].map((local) => SH + local));

export function buildModel({ store, nodeRange, objectRange }: ParsedTurtle): Model {
  const nn = DataFactory.namedNode;
  const objects = (s: Term, p: string): Term[] => store.getObjects(s, nn(p), null);
  const object = (s: Term, p: string): Term | undefined => objects(s, p)[0];
  const has = (s: Term, p: string, o?: string) =>
    store.countQuads(s, nn(p), o ? nn(o) : null, null) > 0;
  const position = (range: { start: number } | undefined) => range?.start ?? Infinity;

  const named = new Map<string, NamedShape>(); // by IRI
  const exportNames = new Set<string>();
  const inProgress = new Set<string>(); // blank-node shapes being built

  const shapesTargeting = new Map<string, Term[]>();
  for (const { subject, object: cls } of store.getQuads(null, nn(SH + "targetClass"), null, null))
    shapesTargeting.set(cls.value, [...(shapesTargeting.get(cls.value) ?? []), subject]);

  const isNodeShape = (node: Term) =>
    has(node, RDF + "type", SH + "NodeShape") ||
    has(node, SH + "property") ||
    has(node, SH + "targetClass");

  /** A reference to the shape at `node`, building it on first use. */
  function reference(node: Term): ValueType {
    if (node.termType === "NamedNode") {
      const existing = named.get(node.value);
      if (existing) return { kind: "shape", name: existing.name };
      const shape: NamedShape = {
        name: unique(pascalCase(localName(node.value)), exportNames) as ShapeName,
        iri: node.value,
        label: object(node, RDFS + "label")?.value,
        source: nodeRange(node),
        targetClasses: [],
        properties: [],
        skipped: [],
      };
      // Registered before its properties are built, so recursive shapes resolve.
      named.set(node.value, shape);
      Object.assign(shape, shapeBody(node));
      // A shape that is itself a class targets that class.
      if (has(node, RDF + "type", RDFS + "Class")) shape.targetClasses.push(node.value);
      return { kind: "shape", name: shape.name };
    }
    // A blank-node shape cannot be referred to by name, so one that refers
    // back to itself has no finite type.
    if (inProgress.has(node.value)) return { kind: "term" };
    inProgress.add(node.value);
    const shape = shapeBody(node);
    inProgress.delete(node.value);
    return { kind: "inline", shape };
  }

  function shapeBody(node: Term): Shape {
    const skipped: string[] = [];
    const candidates = objects(node, SH + "property")
      .filter((propertyShape) => object(propertyShape, SH + "deactivated")?.value !== "true")
      .sort(
        (a, b) =>
          position(objectRange(node, SH + "property", a)) -
          position(objectRange(node, SH + "property", b)),
      )
      .flatMap((propertyShape) => {
        const path = object(propertyShape, SH + "path");
        if (path?.termType === "NamedNode") {
          const name = camelCase(
            object(propertyShape, SH + "name")?.value ?? localName(path.value),
          );
          return [{ propertyShape, path, name }];
        }
        const label =
          propertyShape.termType === "NamedNode"
            ? localName(propertyShape.value)
            : "anonymous property shape";
        skipped.push(`${label}: only predicate paths are supported`);
        return [];
      });

    // Two properties with the same sh:name both fall back to the local name
    // of their path, so the result does not depend on their order.
    const taken = new Set(["$shape", "$node"]);
    const properties = candidates.map(({ propertyShape, path, name }): Property => {
      const shared = candidates.filter((other) => other.name === name).length > 1;
      return {
        name: unique(shared ? camelCase(localName(path.value)) : name, taken),
        path: path.value,
        cardinality: cardinality(
          Number(object(propertyShape, SH + "minCount")?.value ?? 0),
          Number(object(propertyShape, SH + "maxCount")?.value ?? Infinity),
        ),
        value: valueType(propertyShape),
        untyped: [...new Set(store.getPredicates(propertyShape, null, null).map((p) => p.value))]
          .filter((predicate) => predicate.startsWith(SH) && !UNREPORTED.has(predicate))
          .map((predicate) => `sh:${predicate.slice(SH.length)}`)
          .sort(),
        source: objectRange(propertyShape, SH + "path", path),
      };
    });

    return {
      targetClasses: objects(node, SH + "targetClass").map((cls) => cls.value),
      properties,
      skipped,
    };
  }

  /** The value type implied by the constraints on a property shape or a member of `sh:or`. */
  function valueType(node: Term): ValueType {
    const shape = object(node, SH + "node");
    if (shape) return reference(shape);

    const alternatives = object(node, SH + "or") ?? object(node, SH + "xone");
    if (alternatives) {
      const members = list(alternatives).map((member) =>
        isNodeShape(member) ? reference(member) : valueType(member),
      );
      return members.length === 1 && members[0] ? members[0] : { kind: "union", members };
    }

    const allowed = object(node, SH + "in");
    if (allowed) return { kind: "enum", values: list(allowed).flatMap(enumValue) };

    const datatype = object(node, SH + "datatype");
    if (datatype)
      return { kind: "literal", datatype: datatype.value, as: representation(datatype.value) };

    const cls = object(node, SH + "class");
    if (cls) {
      // Narrowed to a shape only when exactly one shape targets the class.
      const [only, ...others] = shapesTargeting.get(cls.value) ?? [];
      return only && others.length === 0 ? reference(only) : { kind: "iri" };
    }

    return object(node, SH + "nodeKind")?.value === SH + "IRI" ? { kind: "iri" } : { kind: "term" };
  }

  function enumValue(term: Term): EnumValue[] {
    if (term.termType === "NamedNode") return [{ kind: "iri", value: term.value }];
    if (term.termType !== "Literal") return [];
    const { value, language, datatype } = term;
    return [
      {
        kind: "literal",
        value,
        language,
        datatype: datatype.value,
        as: representation(datatype.value),
      },
    ];
  }

  function list(head: Term): Term[] {
    const items: Term[] = [];
    const seen = new Set<string>();
    for (
      let cell: Term | undefined = head;
      cell && !seen.has(cell.value);
      cell = object(cell, RDF + "rest")
    ) {
      seen.add(cell.value);
      items.push(...objects(cell, RDF + "first"));
    }
    return items;
  }

  // Declared node shapes are the entry points; the rest are reached by reference.
  for (const node of store.getSubjects(nn(RDF + "type"), nn(SH + "NodeShape"), null))
    reference(node);

  const inSourceOrder = [...named.values()].sort((a, b) => position(a.source) - position(b.source));
  return { shapes: Object.fromEntries(inSourceOrder.map((shape) => [shape.name, shape])) };
}

function cardinality(min: number, max: number): Cardinality {
  if (max === 1)
    return min === 1
      ? { kind: "one" }
      : min === 0
        ? { kind: "optional" }
        : { kind: "many", min, max };
  return { kind: "many", min, max: Number.isFinite(max) ? max : null };
}

const localName = (iri: string) =>
  iri.slice(Math.max(iri.lastIndexOf("#"), iri.lastIndexOf("/"), iri.lastIndexOf(":")) + 1);
const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const identifier = (text: string) => (/^[\p{L}_]/u.test(text) ? text : `_${text}`);
const pascalCase = (text: string) => identifier(words(text).map(capitalize).join(""));

/** "creation date" -> creationDate, "DOI" -> doi, "ISBN-10" -> isbn10, "isPartOf" -> isPartOf */
function camelCase(text: string): string {
  const [head = "", ...tail] = words(text);
  const first =
    head === head.toUpperCase() ? head.toLowerCase() : head.charAt(0).toLowerCase() + head.slice(1);
  return identifier(first + tail.map(capitalize).join(""));
}

function unique(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  taken.add(name);
  return name;
}
