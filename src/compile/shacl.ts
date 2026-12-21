// SHACL shapes graph -> model. The only place that interprets SHACL.

import { DataFactory } from "n3";
import type { Term } from "@rdfjs/types";
import { booleanOf, numberOf } from "../ir.ts";
import type {
  Bounds,
  Cardinality,
  EnumValue,
  Model,
  NamedShape,
  NodeKind,
  Path,
  Property,
  Range,
  Representation,
  Shape,
  ShapeName,
  ValueType,
} from "../ir.ts";
import type { ParsedTurtle } from "./turtle.ts";

const SH = "http://www.w3.org/ns/shacl#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const XSD = "http://www.w3.org/2001/XMLSchema#";

/** How SHACL addresses the members of an RDF list: `( [ sh:zeroOrMorePath rdf:rest ] rdf:first )`. */
const LIST_MEMBERS: Path = {
  kind: "sequence",
  paths: [
    { kind: "zeroOrMore", path: { kind: "predicate", iri: RDF + "rest" } },
    { kind: "predicate", iri: RDF + "first" },
  ],
};

// Looked up by IRIs from the file, so these are maps: an object would answer to `constructor`.
const REPRESENTATIONS = new Map<string, Representation>(
  Object.entries({
    [RDF + "langString"]: "langString",
    [XSD + "string"]: "string",
    [XSD + "anyURI"]: "string",
    [XSD + "boolean"]: "boolean",
    [XSD + "dateTime"]: "dateTime",
    [XSD + "dateTimeStamp"]: "dateTimeStamp",
    [XSD + "decimal"]: "decimal",
    [XSD + "double"]: "double",
    [XSD + "float"]: "double",
    ...Object.fromEntries(
      ["integer", "int", "long", "short", "nonNegativeInteger", "positiveInteger"].map((type) => [
        XSD + type,
        "integer",
      ]),
    ),
  } satisfies Record<string, Representation>),
);
const representation = (datatype: string): Representation =>
  REPRESENTATIONS.get(datatype) ?? "term";

/** The values of `sh:nodeKind`. */
const NODE_KINDS = new Map<string, NodeKind[]>([
  [SH + "IRI", ["NamedNode"]],
  [SH + "BlankNode", ["BlankNode"]],
  [SH + "Literal", ["Literal"]],
  [SH + "BlankNodeOrIRI", ["NamedNode", "BlankNode"]],
  [SH + "IRIOrLiteral", ["NamedNode", "Literal"]],
  [SH + "BlankNodeOrLiteral", ["BlankNode", "Literal"]],
]);

/** Predicates that constrain nothing. */
const INERT = [
  "name",
  "description",
  "order",
  "group",
  "message",
  "severity",
  "defaultValue",
  "deactivated",
];
/** What is read of a property shape beside its value type: where its values are, and how many there may be. */
const OF_PROPERTY = ["path", "minCount", "maxCount"];

/**
 * A declaration in the shapes file that cannot be used. It is a fault of the
 * file, found while the model is built, so no data is involved: a node that
 * does not fit its shape raises the runtime's `ShapeError`, never this.
 */
export class SchemaError extends Error {
  override name = "SchemaError";
  /** Where the declaration is written, if that is known. */
  readonly range: Range | undefined;

  constructor(message: string, range: Range | undefined) {
    super(message);
    this.range = range;
  }
}

export function buildModel({ content, store, nodeRange, objectRange }: ParsedTurtle): Model {
  const nn = DataFactory.namedNode;
  const objects = (s: Term, p: string): Term[] => store.getObjects(s, nn(p), null);
  const object = (s: Term, p: string): Term | undefined => objects(s, p)[0];
  const has = (s: Term, p: string, o?: string) =>
    store.countQuads(s, nn(p), o ? nn(o) : null, null) > 0;
  const position = (range: { start: number } | undefined) => range?.start ?? Infinity;

  const named = new Map<string, NamedShape>(); // by IRI
  const exportNames = new Set<string>();
  /**
   * The blank-node shapes and constraints being worked out within one named
   * shape, each of which contains the next.
   */
  let expanding = new Set<string>();
  /** Works out what `node` says, unless that is already being done further up: then it has no finite type. */
  function expand(node: Term, work: () => Described): Described {
    const key = `${node.termType} ${node.value}`;
    if (expanding.has(key)) return { type: { kind: "term" }, omitted: [RECURSIVE] };
    expanding.add(key);
    try {
      return work();
    } finally {
      expanding.delete(key);
    }
  }
  /**
   * The body of a named shape, worked out apart from whatever led to it. A
   * way back to the shape ends in a reference to its name, which is a finite
   * type, so nothing further up can make a constraint in it contain itself.
   */
  function apart(node: Term): Shape {
    const outer = expanding;
    expanding = new Set();
    try {
      return shapeBody(node);
    } finally {
      expanding = outer;
    }
  }

  /** The property shapes of a node shape, or nested in a property shape, that are in force. */
  const properties = (node: Term) =>
    objects(node, SH + "property").filter((each) => {
      const deactivated = object(each, SH + "deactivated");
      return !deactivated || booleanOf(deactivated.value) !== true;
    });
  /** How many values a property shape allows. */
  const counts = (node: Term): Bounds => ({
    min: count(node, "minCount") ?? 0,
    max: count(node, "maxCount") ?? null,
  });
  /**
   * A count that a property shape states. It has to be a non-negative
   * integer, and one that is not is refused here: read as a number it would
   * be `NaN`, which bounds nothing and is `null` in the embedded model.
   */
  function count(node: Term, local: "minCount" | "maxCount"): number | undefined {
    const value = object(node, SH + local);
    if (!value) return undefined;
    const number = value.termType === "Literal" ? numberOf(value.value, "integer") : undefined;
    if (number !== undefined && number >= 0 && Number.isSafeInteger(number)) return number;
    const range = objectRange(node, SH + local, value);
    const written = range ? content.slice(range.start, range.end) : value.value;
    // Syntax errors say which line as well, and the loader has nothing else to go by.
    const line = range ? ` (line ${content.slice(0, range.start).split(/\r\n|\r|\n/).length})` : "";
    throw new SchemaError(`sh:${local} ${written} is not a non-negative integer${line}`, range);
  }
  /** The values of a constraint that count. */
  const values = (node: Term, predicate: string) =>
    predicate === SH + "property" ? properties(node) : objects(node, predicate);

  const isNodeShape = (node: Term) =>
    has(node, RDF + "type", SH + "NodeShape") ||
    has(node, SH + "property") ||
    has(node, SH + "targetClass");

  /** The classes whose instances a shape is for: those it names, and itself if it is also a class. */
  const targetClasses = (node: Term): string[] => {
    // A class is an IRI. A literal that spells one is not it.
    const stated = objects(node, SH + "targetClass")
      .filter((cls) => cls.termType === "NamedNode")
      .map((cls) => cls.value);
    const implicit =
      node.termType === "NamedNode" && isNodeShape(node) && has(node, RDF + "type", RDFS + "Class");
    return [...new Set(implicit ? [...stated, node.value] : stated)];
  };
  /** The shapes that target each class, once each. */
  const shapesTargeting = new Map<string, Term[]>();
  for (const subject of [
    ...store.getSubjects(nn(SH + "targetClass"), null, null),
    ...store.getSubjects(nn(RDF + "type"), nn(RDFS + "Class"), null),
  ])
    for (const cls of targetClasses(subject)) {
      const shapes = shapesTargeting.get(cls) ?? [];
      if (!shapes.some((shape) => shape.equals(subject)))
        shapesTargeting.set(cls, [...shapes, subject]);
    }

  /** A reference to the shape at `node`, building it on first use. */
  function reference(node: Term): Described {
    if (node.termType === "NamedNode") {
      const existing = named.get(node.value);
      if (existing) return exactly({ kind: "shape", name: existing.name });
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
      Object.assign(shape, apart(node));
      return exactly({ kind: "shape", name: shape.name });
    }
    // A blank-node shape cannot be referred to by name.
    return expand(node, () => exactly({ kind: "inline", shape: shapeBody(node) }));
  }

  /** Whether a named node is the subject of no triple, so the file does not say what shape it is. */
  const isUndescribed = (node: Term) =>
    node.termType === "NamedNode" && store.countQuads(node, null, null, null) === 0;

  function undescribed(node: Term, source: Range | undefined): ValueType | undefined {
    if (!isUndescribed(node)) return undefined;
    return {
      kind: "undescribed",
      iri: node.value,
      name: pascalCase(localName(node.value)),
      source,
    };
  }

  /** A predicate as the Turtle at `range` writes it: `dc:title`, or the IRI itself where that is written out. */
  function written(range: Range | undefined, iri: string): string {
    const token = range && content.slice(range.start, range.end);
    return token && !token.startsWith("<") ? token : iri;
  }

  function shapeBody(node: Term): Shape {
    const skipped: string[] = [];
    const candidates = properties(node)
      .sort(
        (a, b) =>
          position(objectRange(node, SH + "property", a)) -
          position(objectRange(node, SH + "property", b)),
      )
      .flatMap((propertyShape) => {
        const pathNode = object(propertyShape, SH + "path");
        const parsed = pathNode && path(pathNode);
        const given = object(propertyShape, SH + "name");
        // Only a single predicate implies a name. Any other path needs sh:name.
        const name =
          given?.value ?? (parsed?.kind === "predicate" ? localName(parsed.iri) : undefined);
        if (pathNode && parsed && name !== undefined) {
          const source =
            parsed.kind === "predicate"
              ? objectRange(propertyShape, SH + "path", pathNode)
              : given && objectRange(propertyShape, SH + "name", given);
          // What the name gives way to, in turn, while another property has the same one.
          const fallbacks =
            parsed.kind === "predicate"
              ? [camelCase(localName(parsed.iri)), written(source, parsed.iri)]
              : [];
          return [{ propertyShape, path: parsed, name: camelCase(name), fallbacks, source }];
        }
        const label =
          propertyShape.termType === "NamedNode"
            ? localName(propertyShape.value)
            : "anonymous property shape";
        skipped.push(
          `${label}: ${parsed ? "a path that is not a single predicate needs sh:name" : "no usable sh:path"}`,
        );
        return [];
      });

    // A name that two paths share gives way for both: to the local name of the
    // path, and if that is shared as well, to the predicate as the Turtle
    // writes it. Property shapes with the same path keep the name, since they
    // read the same values whatever their order.
    const named = [0, 1].reduce(
      (all, round) =>
        all.map((each) =>
          all.some((other) => other.name === each.name && !samePath(other.path, each.path))
            ? { ...each, name: each.fallbacks[round] ?? each.name }
            : each,
        ),
      candidates,
    );

    // The first to have a name keeps it and the rest get a number, which is
    // chosen with every name known, so that it is not what another is called.
    const given = new Set(["$shape", "$node", "toJSON"]);
    const taken = new Set([...given, ...named.map((each) => each.name)]);
    const built = named.map(({ propertyShape, path, name, source }): Property => {
      const { type, omitted } = described(propertyShape, OF_PROPERTY);
      const first = !given.has(name);
      given.add(name);
      return {
        name: first ? name : unique(name, taken),
        path,
        cardinality: cardinality(counts(propertyShape)),
        value: type,
        description: object(propertyShape, SH + "description")?.value,
        untyped: [...new Set(omitted)].sort(),
        source,
      };
    });

    return {
      targetClasses: targetClasses(node),
      properties: built,
      skipped,
    };
  }

  /**
   * What the constraints on a property shape, or on a member of `sh:or`, come
   * to. Each is looked at once, so the type and the list of what it leaves
   * out cannot disagree. `read` names what the caller reads of the node itself.
   */
  function described(node: Term, read: readonly string[] = []): Described {
    return expand(node, () => constraints(node, read));
  }

  function constraints(node: Term, read: readonly string[]): Described {
    const decided = deciding(node);
    const nodeKinds = NODE_KINDS.get(object(node, SH + "nodeKind")?.value ?? "");
    // A node kind that SHACL does not define is not checked.
    const used = new Set(
      [...INERT, ...read, ...(nodeKinds ? ["nodeKind"] : [])].map((local) => SH + local),
    );
    const own = store
      .getPredicates(node, null, null)
      .map((predicate) => predicate.value)
      .filter((predicate) => predicate.startsWith(SH) && !used.has(predicate))
      .filter(
        (predicate) => values(node, predicate).length > (decided ? spent(decided, predicate) : 0),
      )
      .map((predicate) => `sh:${predicate.slice(SH.length)}`);
    const { type, omitted } = decided ? constrained(node, decided) : exactly({ kind: "term" });
    if (!nodeKinds) return { type, omitted: [...own, ...omitted] };
    // Alone, sh:nodeKind makes the value the term itself. Beside another
    // constraint it leaves the type as it is and adds a check.
    const narrowed: ValueType =
      type.kind === "term"
        ? { kind: "nodeKind", of: nodeKinds }
        : type.kind === "nodeKind"
          ? { kind: "nodeKind", of: type.of.filter((each) => nodeKinds.includes(each)) }
          : { kind: "only", of: nodeKinds, value: type };
    return { type: narrowed, omitted: [...own, ...omitted] };
  }

  /**
   * The constraint that decides the value type of a property shape or a member
   * of `sh:or`: the first one present, in this order. The others are not read.
   */
  function deciding(node: Term): Deciding | undefined {
    const nested = properties(node);
    // Paths yield sets, so a list is recognised by its shape and read in order.
    const members = nested.find((each) => {
      const nestedPath = object(each, SH + "path");
      return nestedPath && samePath(path(nestedPath), LIST_MEMBERS);
    });
    if (members) return { by: "members", constraint: members };
    const shapes = objects(node, SH + "node");
    // One that is not described comes first, so that it is reported.
    const shape = shapes.find(isUndescribed) ?? shapes[0];
    if (shape) return { by: "node", constraint: shape };
    for (const by of ["or", "xone", "in", "datatype", "class"] as const) {
      const constraint = object(node, SH + by);
      if (constraint) return { by, constraint };
    }
    // Last, since each of the others says more about a value than its properties do.
    if (nested.length > 0) return { by: "properties" };
  }

  /** The value type that the deciding constraint gives, without regard to `sh:nodeKind`. */
  function constrained(node: Term, decided: Deciding): Described {
    if (decided.by === "properties") return exactly({ kind: "inline", shape: shapeBody(node) });
    const { by, constraint } = decided;
    switch (by) {
      case "members": {
        const member = described(constraint, OF_PROPERTY);
        return {
          type: { kind: "list", member: member.type, ...counts(constraint) },
          omitted: member.omitted,
        };
      }
      case "node": {
        const missing = undescribed(constraint, objectRange(node, SH + "node", constraint));
        return missing ? exactly(missing) : reference(constraint);
      }
      case "or":
      case "xone": {
        const members = cells(constraint).flatMap((cell) =>
          objects(cell, RDF + "first").map((member) => {
            const missing = undescribed(member, objectRange(cell, RDF + "first", member));
            if (missing) return exactly(missing);
            // A nested property may be there to make the member a list, not a shape.
            const shape = isNodeShape(member) && deciding(member)?.by !== "members";
            // A node shape has properties of its own to say what they leave out.
            return shape ? reference(member) : described(member);
          }),
        );
        const [only, ...others] = members.map((member) => member.type);
        return {
          type:
            only && others.length === 0
              ? only
              : { kind: "union", members: members.map((member) => member.type) },
          omitted: members.flatMap((member) => member.omitted),
        };
      }
      case "in":
        return exactly({ kind: "enum", values: list(constraint).flatMap(enumValue) });
      case "datatype":
        return exactly({
          kind: "literal",
          datatype: constraint.value,
          as: representation(constraint.value),
        });
      case "class": {
        // Narrowed to a shape only when exactly one shape targets the class.
        const targeting =
          constraint.termType === "NamedNode" ? shapesTargeting.get(constraint.value) : [];
        const [only, ...others] = targeting ?? [];
        // An instance of a class is a node of either kind, and nothing else is known of it.
        return only && others.length === 0
          ? reference(only)
          : exactly({ kind: "nodeKind", of: ["NamedNode", "BlankNode"] });
      }
    }
  }

  function path(node: Term): Path | undefined {
    if (node.termType === "NamedNode") return { kind: "predicate", iri: node.value };
    if (has(node, RDF + "first")) return combined("sequence", list(node));
    const alternatives = object(node, SH + "alternativePath");
    if (alternatives) return combined("alternative", list(alternatives));
    for (const kind of ["inverse", "zeroOrMore", "oneOrMore", "zeroOrOne"] as const) {
      const inner = object(node, `${SH}${kind}Path`);
      const parsed = inner && path(inner);
      if (parsed) return { kind, path: parsed };
    }
  }

  function combined(kind: "sequence" | "alternative", nodes: Term[]): Path | undefined {
    const paths = nodes.map(path);
    return paths.every((each) => each !== undefined) ? { kind, paths } : undefined;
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

  const list = (head: Term): Term[] => cells(head).flatMap((cell) => objects(cell, RDF + "first"));

  /** The cells of an RDF list, up to its end or to a cell it has been through already. */
  function cells(head: Term): Term[] {
    // A blank node and an IRI can have the same value, so the kind of term is part of the key.
    const key = (cell: Term) => `${cell.termType} ${cell.value}`;
    const seen = new Map<string, Term>();
    for (
      let cell: Term | undefined = head;
      cell && !seen.has(key(cell));
      cell = object(cell, RDF + "rest")
    )
      seen.set(key(cell), cell);
    return [...seen.values()];
  }

  // Declared node shapes are the entry points; the rest are reached by reference.
  for (const node of store.getSubjects(nn(RDF + "type"), nn(SH + "NodeShape"), null))
    reference(node);

  const inSourceOrder = [...named.values()].sort((a, b) => position(a.source) - position(b.source));
  return { shapes: Object.fromEntries(inSourceOrder.map((shape) => [shape.name, shape])) };
}

/** The constraint that decides a value type. `properties` stands for every nested property shape together. */
type Deciding =
  | { by: "members" | "node" | "or" | "xone" | "in" | "datatype" | "class"; constraint: Term }
  | { by: "properties" };

/** How many values of a predicate the deciding constraint accounts for. */
function spent(decided: Deciding, predicate: string): number {
  switch (decided.by) {
    case "properties":
      return predicate === SH + "property" ? Infinity : 0;
    case "members":
      return predicate === SH + "property" ? 1 : 0;
    default:
      // Only one value of the deciding predicate is used.
      return predicate === SH + decided.by ? 1 : 0;
  }
}

/** A value type, and the `sh:` constraints written beside it that it leaves out. */
interface Described {
  type: ValueType;
  omitted: string[];
}

const exactly = (type: ValueType): Described => ({ type, omitted: [] });

/** Stands among the omitted constraints for one that contains itself. */
const RECURSIVE = "a constraint that refers to itself";

function cardinality(bounds: Bounds): Cardinality {
  if (bounds.max === 1 && bounds.min === 1) return { kind: "one" };
  if (bounds.max === 1 && bounds.min === 0) return { kind: "optional" };
  return { kind: "many", ...bounds };
}

const samePath = (a: Path | undefined, b: Path) => JSON.stringify(a) === JSON.stringify(b);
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
