// Build the shared model from the declarations in a shapes graph.
// `reference` registers named shapes, `shapeBody` builds their fields, and
// `describeValue` infers the type and runtime checks for each value.

import type { Term } from "@rdfjs/types";
import type {
  Bounds,
  Cardinality,
  EnumValue,
  Model,
  NamedShape,
  NodeKind,
  ObjectShape,
  Path,
  Property,
  Range,
  Representation,
  Shape,
  ShapeName,
  UnionShape,
  ValueType,
} from "../ir.ts";
import { shapeOf } from "../ir.ts";
import { RDF, RDFS, SH, XSD } from "../namespaces.ts";
import { declarations } from "./declarations.ts";
import type { Candidate } from "./declarations.ts";
import { reader, samePath, termKey } from "./graph.ts";
import { localName, pascalCase, propertyNames, unique } from "./names.ts";
import { position } from "./turtle.ts";
import type { ParsedTurtle } from "./turtle.ts";

/** The path `( [ sh:zeroOrMorePath rdf:rest ] rdf:first )` selects the members of an RDF list. */
const LIST_MEMBERS: Path = {
  kind: "sequence",
  paths: [
    { kind: "zeroOrMore", path: { kind: "predicate", iri: RDF + "rest" } },
    { kind: "predicate", iri: RDF + "first" },
  ],
};

// Use maps for keys from Turtle. An object lookup could match an inherited key like `constructor`.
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

/** Exclude these predicates from the list of unhandled constraints. */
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
/** Property metadata handled separately from value type inference. */
const OF_PROPERTY = ["path", "minCount", "maxCount"];
/** These predicates allow a property shape to supply counts without defining another field. */
const OF_COUNT = [...OF_PROPERTY, "message", "severity", "order", "group"];
/**
 * `targetClass` controls batch selection. `ignoredProperties` belongs to
 * `sh:closed`. Report unsupported target predicates in the shape's doc comment.
 */
const OF_SHAPE = ["targetClass", "ignoredProperties"];

export function buildModel(turtle: ParsedTurtle): Model {
  const { nodeRange, objectRange } = turtle;
  const graph = reader(turtle.store);
  const { objects, object, subjects, predicates, cells, list, path } = graph;
  const declared = declarations(turtle, graph);

  const named = new Map<string, NamedShape>(); // by IRI
  const exportNames = new Set<string>();
  /** Inline shapes and constraints on the current recursion path. */
  let expanding = new Set<string>();
  /** Stop recursive inline expansion at `Term` and record the missing type information. */
  function expand(node: Term, work: () => Described): Described {
    const key = termKey(node);
    if (expanding.has(key)) return { type: { kind: "term" }, omitted: [RECURSIVE] };
    expanding.add(key);
    try {
      return work();
    } finally {
      expanding.delete(key);
    }
  }
  /**
   * Start a fresh recursion path for each named shape. References back to
   * the shape use its name, so a shared inline constraint can safely expand
   * again inside the new shape.
   */
  function apart<Body>(build: () => Body): Body {
    const outer = expanding;
    expanding = new Set();
    try {
      return build();
    } finally {
      expanding = outer;
    }
  }

  /** Build a named shape on first use or expand an anonymous shape inline. */
  function reference(node: Term): Described {
    const union = isUnion(node);
    // Only unions of objects can expose the four node mapping methods.
    if (union && (node.termType !== "NamedNode" || !describesObjects(node)))
      return describeValue(node, OF_SHAPE);
    if (node.termType === "NamedNode") {
      const existing = named.get(node.value);
      if (existing) return exactly({ kind: "shape", name: existing.name });
      const declaration = {
        name: unique(pascalCase(localName(node.value)), exportNames) as ShapeName,
        iri: node.value,
        label: object(node, RDFS + "label")?.value,
        source: nodeRange(node),
        targetClasses: declared.targetClasses(node),
        classes: declared.classes(node),
        untyped: [],
      };
      // Register the name before resolving recursive references.
      if (union) {
        const shape: UnionShape = { kind: "union", ...declaration, value: { kind: "term" } };
        named.set(node.value, shape);
        const { type, omitted } = apart(() => describeValue(node, OF_SHAPE));
        Object.assign(shape, { value: type, untyped: sorted(omitted) });
      } else {
        const shape: ObjectShape = { kind: "object", ...declaration, properties: [], skipped: [] };
        named.set(node.value, shape);
        Object.assign(
          shape,
          apart(() => shapeBody(node)),
          { untyped: omittedFromObject(node) },
        );
      }
      return exactly({ kind: "shape", name: declaration.name });
    }
    return expand(node, () => ({
      type: { kind: "inline", shape: shapeBody(node) },
      omitted: omittedFromObject(node),
    }));
  }

  /** Constraints and targets omitted from an object shape. */
  const omittedFromObject = (node: Term) =>
    sorted(omittedConstraints(node, { by: "properties" }, [...OF_SHAPE, ...classRead(node)]));

  /** Report `sh:class` as omitted if any of its values is not an IRI. */
  const classRead = (node: Term) =>
    declared.classes(node).length === objects(node, SH + "class").length ? ["class"] : [];

  /** A node shape with properties always produces an object, even if it also declares a union. */
  function isUnion(node: Term): boolean {
    const by = selectConstraint(node)?.by;
    return (by === "or" || by === "xone") && declared.properties(node).length === 0;
  }

  /**
   * Check whether every union member maps to an object before registering
   * the union by name. Recursive references may pass through a member.
   */
  function describesObjects(node: Term, seen = new Set<string>()): boolean {
    const key = termKey(node);
    if (seen.has(key) || declared.isUndescribed(node)) return true;
    seen.add(key);
    const selected = selectConstraint(node);
    if (selected?.by === "members") return false;
    if (selected && "constraint" in selected && isUnion(node))
      return list(selected.constraint).every((member) => describesObjects(member, seen));
    if (declared.isNodeShape(node)) return true;
    if (selected?.by === "node") return describesObjects(selected.constraint, seen);
    if (selected?.by !== "class") return false;
    const shape = shapeForClass(selected.constraint);
    return shape !== undefined && describesObjects(shape, seen);
  }

  /** Infer a shape from `sh:class` only when exactly one shape targets the class. */
  function shapeForClass(cls: Term): Term | undefined {
    const [only, ...others] =
      cls.termType === "NamedNode" ? declared.shapesTargeting(cls.value) : [];
    return others.length === 0 ? only : undefined;
  }

  function undescribed(node: Term, source: Range | undefined): ValueType | undefined {
    if (!declared.isUndescribed(node)) return undefined;
    return {
      kind: "undescribed",
      iri: node.value,
      name: pascalCase(localName(node.value)),
      source,
    };
  }

  /** Build fields in source order and record why any property shapes were skipped. */
  function shapeBody(node: Term): Shape {
    const written = declared
      .properties(node)
      .sort(
        (a, b) =>
          position(objectRange(node, SH + "property", a)) -
          position(objectRange(node, SH + "property", b)),
      );
    const counted: Counted[] = [];
    const skipped: string[] = [];
    for (const propertyShape of written) {
      const { describing, bounds } = together(propertyShape, written);
      const candidate = declared.candidate(propertyShape);
      if (describing.includes(propertyShape)) {
        if ("skipped" in candidate) skipped.push(candidate.skipped);
        else counted.push({ ...candidate, bounds });
      } else if ("skipped" in candidate && describing.every(isSkipped)) {
        // No generated field on this path can enforce the count.
        skipped.push(candidate.skipped);
      }
    }
    return {
      targetClasses: declared.targetClasses(node),
      classes: declared.classes(node),
      properties: propertyNames(counted).map(property),
      skipped,
    };
  }

  const isSkipped = (propertyShape: Term) => "skipped" in declared.candidate(propertyShape);

  /**
   * Intersect the counts from every property shape on the same path before
   * resolving field names. For example, `[ sh:path ex:author ; sh:minCount 1 ]`
   * makes a shared author property required without adding a second field.
   * If every shape only specifies counts, use the first to define the field.
   */
  function together(propertyShape: Term, among: readonly Term[]): Together {
    const own = pathOf(propertyShape);
    const others = among.filter((each) => {
      const other = pathOf(each);
      return each !== propertyShape && own && other && samePath(own, other);
    });
    const onPath = among.filter((each) => each === propertyShape || others.includes(each));
    const describing = onPath.filter((each) => !onlyCounts(each));
    return {
      describing: describing.length > 0 ? describing : onPath.slice(0, 1),
      counting: onPath.filter(onlyCounts),
      bounds: others.map(declared.counts).reduce(narrower, declared.counts(propertyShape)),
    };
  }

  function pathOf(propertyShape: Term): Path | undefined {
    const node = object(propertyShape, SH + "path");
    return node && path(node);
  }

  /** Does this shape specify only a path, counts and optional metadata? */
  const onlyCounts = (node: Term) =>
    predicates(node).every(
      (each) => each === RDF + "type" || OF_COUNT.some((local) => each === SH + local),
    );

  function property({ propertyShape, path, name, source, bounds }: Counted): Property {
    const { type, omitted } = describeValue(propertyShape, OF_PROPERTY);
    return {
      name,
      path,
      cardinality: cardinality(bounds),
      value: type,
      description: object(propertyShape, SH + "description")?.value,
      untyped: sorted(omitted),
      source,
    };
  }

  /**
   * Infer a property or union member's type and record unused constraints.
   * `read` lists predicates already handled by the caller.
   */
  function describeValue(node: Term, read: readonly string[] = []): Described {
    return expand(node, () => {
      const selected = selectConstraint(node);
      // Keep unknown node kinds in the list of omitted constraints.
      const nodeKinds = NODE_KINDS.get(object(node, SH + "nodeKind")?.value ?? "");
      const own = omittedConstraints(node, selected, [
        ...read,
        ...(nodeKinds ? ["nodeKind"] : []),
        ...classRead(node),
      ]);
      const { type, omitted } = selected
        ? typeFromConstraint(node, selected)
        : exactly({ kind: "term" });
      const value = nodeKinds ? applyNodeKind(type, nodeKinds) : type;
      const classes = declared.classes(node);
      return {
        type: classes.length > 0 ? { kind: "instance", classes, value } : value,
        omitted: [...own, ...omitted],
      };
    });
  }

  /**
   * Select the first applicable constraint in precedence order.
   * `describeValue` applies class and node kind checks independently.
   */
  function selectConstraint(node: Term): Deciding | undefined {
    const nested = declared.properties(node);
    // Recognize lists before ordinary paths so traversal preserves order and duplicates.
    const onMembers = nested.find((each) => samePath(pathOf(each), LIST_MEMBERS));
    if (onMembers) {
      const { describing, counting, bounds } = together(onMembers, nested);
      const constraint = describing[0] ?? onMembers;
      const read = new Set([constraint, ...counting]).size;
      return { by: "members", constraint, bounds, read };
    }
    const shapes = objects(node, SH + "node");
    // Prioritize an unresolved reference so the emitter can flag it in the Turtle source.
    const shape = shapes.find(declared.isUndescribed) ?? shapes[0];
    if (shape) return { by: "node", constraint: shape };
    for (const by of ["or", "xone", "in", "datatype", "class"] as const) {
      const constraint = object(node, SH + by);
      if (constraint) return { by, constraint };
    }
    // Nested properties define an inline object when no other constraint supplies the type.
    if (nested.length > 0) return { by: "properties" };
  }

  /**
   * Report unused predicates and extra values of partially used predicates.
   * Nested constraints report their own omissions.
   */
  function omittedConstraints(
    node: Term,
    selected: Deciding | undefined,
    read: readonly string[],
  ): string[] {
    const used = new Set([...INERT, ...read].map((local) => SH + local));
    return predicates(node)
      .filter((predicate) => predicate.startsWith(SH) && !used.has(predicate))
      .filter(
        (predicate) =>
          declared.values(node, predicate).length >
          (selected ? consumedCount(selected, predicate) : 0),
      )
      .map((predicate) => `sh:${predicate.slice(SH.length)}`);
  }

  /** Build the selected representation, recursively resolving nested shapes. */
  function typeFromConstraint(node: Term, selected: Deciding): Described {
    if (selected.by === "properties") return exactly({ kind: "inline", shape: shapeBody(node) });
    if (selected.by === "members") {
      const { type: member, omitted } = describeValue(selected.constraint, OF_PROPERTY);
      return { type: { kind: "list", member, ...selected.bounds }, omitted };
    }
    const { by, constraint } = selected;
    switch (by) {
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
            // A list member can itself contain `sh:property`.
            const shape =
              (declared.isNodeShape(member) || isUnion(member)) &&
              selectConstraint(member)?.by !== "members";
            return shape ? reference(member) : describeValue(member);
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
        const shape = shapeForClass(constraint);
        // Without a unique target shape, an instance can be an IRI or a blank node.
        return shape
          ? reference(shape)
          : exactly({ kind: "nodeKind", of: ["NamedNode", "BlankNode"] });
      }
    }
  }

  // Start with explicit node shapes and discover other shapes through references.
  for (const node of subjects(RDF + "type", SH + "NodeShape")) reference(node);

  const inSourceOrder = [...named.values()].sort((a, b) => position(a.source) - position(b.source));
  const model: Model = {
    shapes: Object.fromEntries(inSourceOrder.map((shape) => [shape.name, shape])),
  };
  for (const shape of inSourceOrder)
    if (shape.kind === "union" && standsFor(model, shape.value).has(shape.name))
      throw declared.refused(
        `${shape.name} is a union that contains itself, so nothing says what its values are`,
        shape.source,
      );
  return model;
}

/** Follow union references until an object boundary. Only cycles through properties are valid. */
function standsFor(model: Model, type: ValueType, found = new Set<ShapeName>()): Set<ShapeName> {
  switch (type.kind) {
    case "only":
    case "instance":
      return standsFor(model, type.value, found);
    case "union":
      for (const member of type.members) standsFor(model, member, found);
      return found;
    case "shape": {
      const { union } = shapeOf(model, type);
      if (!union || found.has(union.name)) return found;
      return standsFor(model, union.value, found.add(union.name));
    }
    default:
      return found;
  }
}

function enumValue(term: Term): EnumValue[] {
  if (term.termType === "NamedNode") return [{ kind: "iri", value: term.value }];
  if (term.termType !== "Literal") return [];
  const { value, language, direction, datatype } = term;
  return [
    {
      kind: "literal",
      value,
      language,
      direction: direction ?? "",
      datatype: datatype.value,
      as: representation(datatype.value),
    },
  ];
}

/** The constraint that determines the representation of a value. */
type Deciding =
  /** Member shape, combined bounds and number of `sh:property` declarations consumed. */
  | { by: "members"; constraint: Term; bounds: Bounds; read: number }
  | { by: "node" | "or" | "xone" | "in" | "datatype" | "class"; constraint: Term }
  | { by: "properties" };

/** Count the predicate values used for type inference so we can report any extras. */
function consumedCount(selected: Deciding, predicate: string): number {
  switch (selected.by) {
    case "properties":
      // All active nested properties contribute to the inline object.
      return predicate === SH + "property" ? Infinity : 0;
    case "members":
      // Include the member shape and the shapes that only supply counts.
      return predicate === SH + "property" ? selected.read : 0;
    case "class":
      // `classRead` accounts for all class checks separately.
      return 0;
    default:
      return predicate === SH + selected.by ? 1 : 0;
  }
}

/**
 * Use the allowed term kinds to narrow a generic term or intersect two
 * kind restrictions. Other representations keep their TypeScript type
 * and gain a runtime check.
 */
function applyNodeKind(type: ValueType, kinds: NodeKind[]): ValueType {
  switch (type.kind) {
    case "term":
      return { kind: "nodeKind", of: kinds };
    case "nodeKind":
      return { kind: "nodeKind", of: type.of.filter((each) => kinds.includes(each)) };
    default:
      return { kind: "only", of: kinds, value: type };
  }
}

/** A field candidate with the combined bounds for its path. */
type Counted = Candidate & { bounds: Bounds };

/** Property shapes grouped by path, with their combined cardinality bounds. */
interface Together {
  describing: Term[];
  counting: Term[];
  bounds: Bounds;
}

/** Inferred value type and constraints to report in the generated doc comment. */
interface Described {
  type: ValueType;
  omitted: string[];
}

const exactly = (type: ValueType): Described => ({ type, omitted: [] });
const sorted = (omitted: readonly string[]) => [...new Set(omitted)].sort();

/** Diagnostic text for a recursive inline constraint. */
const RECURSIVE = "a constraint that refers to itself";

/** Intersect two sets of cardinality bounds. */
const narrower = (a: Bounds, b: Bounds): Bounds => ({
  min: Math.max(a.min, b.min),
  max: a.max === null || b.max === null ? (a.max ?? b.max) : Math.min(a.max, b.max),
});

function cardinality(bounds: Bounds): Cardinality {
  if (bounds.max === 1 && bounds.min === 1) return { kind: "one" };
  if (bounds.max === 1 && bounds.min === 0) return { kind: "optional" };
  return { kind: "many", ...bounds };
}
