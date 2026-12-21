// The runtime half: the types the generated module refers to, and the code
// that maps an RDF/JS dataset to objects of those types, according to the
// model the types came from.
//
// A node is mapped in full before it is returned: every property, and every
// node those refer to. What a type claims is checked on the way: cardinality,
// term kind, datatype, lexical form. Data that does not fit raises a
// ShapeError; it never produces a value of the wrong type. Constraints that
// types cannot express (sh:pattern, ranges, SPARQL) are not checked.

import type { BlankNode, DatasetCore, Literal, NamedNode, Term } from "@rdfjs/types";
import { numberOf, shapeNamed } from "./ir.ts";
import type {
  Bounds,
  EnumValue,
  Model,
  NamedShape,
  NodeKind,
  Path,
  Property,
  Representation,
  Shape as ShapeModel,
  ValueType,
} from "./ir.ts";

export type { BlankNode, Literal, Model, Term };

/** An IRI, as a string. */
export type IRI = string;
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

export interface Shape<T> {
  readonly name: string;
  readonly iri: IRI;
  readonly targetClasses: readonly IRI[];
  /** Maps a node, whatever its type. Throws a `ShapeError` if it, or a node it leads to, does not fit. */
  from(dataset: DatasetCore, node: Term | IRI): T;
  /** Maps every node whose `rdf:type` is one of the target classes. Throws the `ShapeError` of the first that does not fit. */
  all(dataset: DatasetCore): T[];
  /** As `from`, with a node that does not fit returned as an error. */
  safeFrom(dataset: DatasetCore, node: Term | IRI): Result<T>;
  /** As `all`, with the targets that fit beside an error for each of the others. */
  safeAll(dataset: DatasetCore): MappingResult<T>;
}

export type Result<T> =
  | { readonly success: true; readonly value: T }
  | { readonly success: false; readonly errors: readonly [ShapeError, ...ShapeError[]] };

export interface MappingResult<T> {
  readonly values: readonly T[];
  /** One for each target that could not be mapped. */
  readonly errors: readonly ShapeError[];
}

/** A step from an object to one of its values: a property name, or a position in an RDF list. */
export type PathSegment = string | number;

/** A value that does not fit its shape. */
interface Cause {
  /** The node that has the value. */
  readonly node: Term;
  /** The shape that describes `node`: its name, or `null` for a blank-node shape. */
  readonly shape: string | null;
  /** The way to the value from the node that was to be mapped. It ends in a property of `node`, or a list position in one. */
  readonly path: readonly PathSegment[];
  readonly reason: string;
}

/** Why a node could not be mapped. */
export class ShapeError extends Error implements Cause {
  override name = "ShapeError";
  /** The node that was to be mapped. */
  readonly root: Term;
  readonly node: Term;
  readonly shape: string | null;
  readonly path: readonly PathSegment[];
  readonly reason: string;

  constructor(root: Term, { node, shape, path, reason }: Cause) {
    // What is wrong is said from the node that has the value, then from the root where that is another.
    const own = path.slice(path.map((segment) => typeof segment).lastIndexOf("string"));
    const from =
      own.length < path.length
        ? ` (${pathText(path).replace(/^\./, "")} of ${describeTerm(root)})`
        : "";
    super(
      `${shape ?? "(anonymous shape)"}${pathText(own)} of ${describeTerm(node)}: ${reason}${from}`,
    );
    this.root = root;
    this.node = node;
    this.shape = shape;
    this.path = path;
    this.reason = reason;
  }
}

/** Why a shape cannot map a node. */
interface Failed {
  /** From the node to a value of its own that does not fit, or else to the node that `next` is about. */
  readonly path: readonly PathSegment[];
  /** Why the node that the path leads to cannot be mapped, where that is what is wrong. */
  readonly next?: Failed;
  /** The value at the end that does not fit. */
  readonly flaw: Omit<Cause, "path">;
}

/** Thrown where an object cannot be finished, and caught where its root was asked for. */
class Failure {
  readonly entry: Entry;
  readonly failed: Failed;
  constructor(entry: Entry, failed: Failed) {
    this.entry = entry;
    this.failed = failed;
  }
}

function shapeError(root: Term, failed: Failed): ShapeError {
  const path: PathSegment[] = [];
  for (let each: Failed | undefined = failed; each; each = each.next) path.push(...each.path);
  return new ShapeError(root, { ...failed.flaw, path });
}

/** `.part[0]["ex:alias"]` */
const pathText = (path: readonly PathSegment[]) =>
  path
    .map((segment) =>
      typeof segment === "string" && IDENTIFIER.test(segment)
        ? `.${segment}`
        : `[${JSON.stringify(segment)}]`,
    )
    .join("");
const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const TYPE: Path = { kind: "predicate", iri: RDF + "type" };
const SUBCLASS_OF: Path = { kind: "predicate", iri: RDFS + "subClassOf" };
/** From a node to the classes it is an instance of, as SHACL has it: its types and every class above them. */
const CLASSES: Path = {
  kind: "sequence",
  paths: [TYPE, { kind: "zeroOrMore", path: SUBCLASS_OF }],
};
const FIRST: Path = { kind: "predicate", iri: RDF + "first" };
const REST: Path = { kind: "predicate", iri: RDF + "rest" };

/** Stops the mapping: a value of the property being read does not fit. */
type Fail = (reason: string) => never;

/** What a shape makes of a node: the two fields every such object has, then one per property. */
type Mapped = { $shape: string | null; $node: Term; [property: string]: unknown };

/** The shape that made each object, which is also how `toJSON` tells them from other values. */
const makers = new WeakMap<object, ShapeModel>();
const isMapped = (value: unknown): value is Mapped =>
  typeof value === "object" && value !== null && makers.has(value);

/** Model -> shape objects, keyed by exported name. */
export function instantiate(model: Model): Record<string, Shape<unknown>> {
  return Object.fromEntries(
    Object.values(model.shapes).map((shape): [string, Shape<unknown>] => [
      shape.name,
      {
        name: shape.name,
        iri: shape.iri,
        targetClasses: shape.targetClasses,
        from: (dataset, node) => orThrow(new Mapping(model, dataset).root(shape, asTerm(node))),
        all(dataset) {
          const mapping = new Mapping(model, dataset);
          return targets(shape, dataset).map((node) => orThrow(mapping.root(shape, node)));
        },
        safeFrom: (dataset, node) => new Mapping(model, dataset).root(shape, asTerm(node)),
        safeAll(dataset) {
          const mapping = new Mapping(model, dataset);
          const results = targets(shape, dataset).map((node) => mapping.root(shape, node));
          return {
            values: results.flatMap((result) => (result.success ? [result.value] : [])),
            errors: results.flatMap((result) => (result.success ? [] : result.errors)),
          };
        },
      },
    ]),
  );
}

const asTerm = (node: Term | IRI) => (typeof node === "string" ? namedNode(node) : node);

function orThrow<T>(result: Result<T>): T {
  if (result.success) return result.value;
  throw result.errors[0];
}

/** The instances of the shape's target classes, subclasses included, once each. */
function targets(shape: ShapeModel, dataset: DatasetCore): Term[] {
  return follow(dataset, CLASSES, shape.targetClasses.map(namedNode), true);
}

/** Values by the shape and node they belong to. */
class Pairs<Value> {
  private readonly byShape = new Map<ShapeModel, Map<string, Value>>();

  get(shape: ShapeModel, node: Term): Value | undefined {
    return this.byShape.get(shape)?.get(termKey(node));
  }

  set(shape: ShapeModel, node: Term, value: Value): void {
    const ofShape = this.byShape.get(shape) ?? new Map<string, Value>();
    this.byShape.set(shape, ofShape.set(termKey(node), value));
  }

  addAll(others: Pairs<Value>): void {
    for (const [shape, theirs] of others.byShape) {
      const ofShape = this.byShape.get(shape) ?? new Map<string, Value>();
      for (const [node, value] of theirs) ofShape.set(node, value);
      this.byShape.set(shape, ofShape);
    }
  }
}

/** An object, and the shape whose properties it is to have. */
interface Entry {
  readonly shape: ShapeModel;
  readonly object: Mapped;
  /** Where the object was first found. A root was not found anywhere. */
  readonly via: Place | undefined;
}

/** Where a value is: the object that has it, and the property and list positions that lead to it from there. */
interface Place {
  readonly entry: Entry;
  readonly path: readonly PathSegment[];
}

/**
 * One call to a method of a shape. It maps a node once for each shape that
 * describes it, so nodes that share a value share the object, and a cycle in
 * the data is a cycle of objects.
 */
class Mapping {
  private readonly model: Model;
  private readonly dataset: DatasetCore;
  /** The objects of the roots that were mapped. */
  private readonly finished = new Pairs<Mapped>();
  /** Why each node that could not be mapped could not, so that it is read once. */
  private readonly failed = new Pairs<Failed>();
  /** The objects of the root being mapped. Some may lack properties, so they are dropped if it fails. */
  private unfinished = new Pairs<Mapped>();
  /** The same objects in the order they were found, which is the order their properties are read in. */
  private found: Entry[] = [];

  constructor(model: Model, dataset: DatasetCore) {
    this.model = model;
    this.dataset = dataset;
  }

  /** Maps a node that was asked for. */
  root(shape: NamedShape, node: Term): Result<Mapped> {
    const finished = this.finished.get(shape, node);
    if (finished) return { success: true, value: finished };
    const failed = this.failed.get(shape, node);
    if (failed) return { success: false, errors: [shapeError(node, failed)] };

    this.unfinished = new Pairs();
    this.found = [];
    const value = this.begin(shape, shape.name, node, undefined);
    try {
      // An object is filled after the one that led to it, not inside it, so
      // the stack is no deeper for data that is. The loop takes in what it adds.
      for (const entry of this.found) this.fill(entry);
    } catch (thrown) {
      if (!(thrown instanceof Failure)) throw thrown;
      // Whatever led to an object that cannot be finished cannot be either.
      let { entry, failed } = thrown;
      this.failed.set(entry.shape, entry.object.$node, failed);
      while (entry.via) {
        failed = { path: entry.via.path, next: failed, flaw: failed.flaw };
        entry = entry.via.entry;
        this.failed.set(entry.shape, entry.object.$node, failed);
      }
      return { success: false, errors: [shapeError(node, failed)] };
    }
    this.finished.addAll(this.unfinished);
    return { success: true, value };
  }

  /** An object for `shape` to describe `node`, whose properties are read later. */
  private begin(
    shape: ShapeModel,
    name: string | null,
    node: Term,
    via: Place | undefined,
  ): Mapped {
    const object: Mapped = { $shape: name, $node: node };
    // Not enumerable, so a copy of the object does not carry it.
    Object.defineProperty(object, "toJSON", { value: () => plain(object, []) });
    makers.set(object, shape);
    this.unfinished.set(shape, node, object);
    this.found.push({ shape, object, via });
    return object;
  }

  /** The object that `shape` makes of the node found at `place`. */
  private object(shape: ShapeModel, name: string | null, node: Term, place: Place): Mapped {
    const existing = this.finished.get(shape, node) ?? this.unfinished.get(shape, node);
    if (existing) return existing;
    const failed = this.failed.get(shape, node);
    if (failed)
      throw new Failure(place.entry, { path: place.path, next: failed, flaw: failed.flaw });
    return this.begin(shape, name, node, place);
  }

  private fill(entry: Entry): void {
    for (const property of entry.shape.properties)
      entry.object[property.name] = this.read(property, { entry, path: [property.name] });
    // Roots share objects, so no caller may change what another one sees.
    Object.freeze(entry.object);
  }

  private fail({ entry, path }: Place, reason: string): never {
    const { $node: node, $shape: shape } = entry.object;
    throw new Failure(entry, { path, flaw: { node, shape, reason } });
  }

  private read({ path, cardinality, value }: Property, place: Place): unknown {
    const terms = follow(this.dataset, path, [place.entry.object.$node], false);
    const expect = (bounds: Bounds) =>
      checkCount(terms.length, bounds, "value", (reason) => this.fail(place, reason));
    const values = () => terms.map((term) => this.convert(term, value, place));
    switch (cardinality.kind) {
      case "one":
        expect({ min: 1, max: 1 });
        return values()[0];
      case "optional":
        expect({ min: 0, max: 1 });
        return values()[0];
      case "many":
        expect(cardinality);
        return Object.freeze(values());
    }
  }

  private convert(term: Term, type: ValueType, place: Place): unknown {
    const fail: Fail = (reason) => this.fail(place, reason);
    const mismatch = () => fail(`${describeTerm(term)} is not ${this.expected(type)}`);
    switch (type.kind) {
      case "literal":
        if (term.termType !== "Literal" || term.datatype.value !== type.datatype) return mismatch();
        return literalValue(term, type.as, fail);
      case "nodeKind":
        if (!isOfKind(term, type.of)) return mismatch();
        return term.termType === "NamedNode" ? term.value : term;
      case "only":
        if (!isOfKind(term, type.of))
          return fail(`${describeTerm(term)} is not ${describeKinds(type.of)}`);
        return this.convert(term, type.value, place);
      case "term":
        return term;
      case "enum": {
        if (term.termType === "Literal") {
          const literals = type.values.filter((value) => value.kind === "literal");
          const match = literals.find((value) => sameTerm(term, value));
          if (match) return literalValue(term, match.as, fail);
        } else if (type.values.some((value) => sameTerm(term, value))) return term.value;
        return mismatch();
      }
      case "shape":
        if (!isNode(term)) return mismatch();
        return this.object(shapeNamed(this.model, type.name), type.name, term, place);
      case "inline":
        if (!isNode(term)) return mismatch();
        return this.object(type.shape, null, term, place);
      case "undescribed":
        // Nothing says what the value should be, so no term fits.
        return mismatch();
      case "list": {
        const members: Term[] = [];
        const cells = new Set<string>();
        for (let cell = term; !isNil(cell);) {
          const [first, ...otherFirsts] = follow(this.dataset, FIRST, [cell], false);
          const [rest, ...otherRests] = follow(this.dataset, REST, [cell], false);
          if (
            !first ||
            !rest ||
            otherFirsts.length + otherRests.length > 0 ||
            cells.has(termKey(cell))
          )
            return fail(`${describeTerm(term)} is not a well-formed RDF list`);
          cells.add(termKey(cell));
          members.push(first);
          cell = rest;
        }
        // SHACL counts value nodes, which are a set: a member that is repeated is one.
        const distinct = new Set(members.map(termKey)).size;
        checkCount(distinct, type, "distinct list member", fail);
        return Object.freeze(
          members.map((member, position) =>
            this.convert(member, type.member, {
              entry: place.entry,
              path: [...place.path, position],
            }),
          ),
        );
      }
      case "union": {
        // The choice is not gone back on: a value that then does not fit the member fails.
        const chosen = this.choose(term, type.members);
        if (!chosen) return mismatch();
        return this.convert(term, chosen.member, place);
      }
    }
  }

  /** The union member with the closest claim to a term, and of several as close, the first. */
  private choose(
    term: Term,
    members: readonly ValueType[],
  ): { member: ValueType; fit: Fit } | undefined {
    let chosen: { member: ValueType; fit: Fit } | undefined;
    for (const member of members) {
      const fit = this.fit(term, member);
      if (fit && (!chosen || FITS.indexOf(fit) < FITS.indexOf(chosen.fit)))
        chosen = { member, fit };
    }
    return chosen;
  }

  /**
   * How a union member claims a term, if it does, judged without reading the
   * term's properties. Shapes are told apart by target class, the only cheap
   * signal. A shape without one claims any node.
   */
  private fit(term: Term, type: ValueType): Fit | undefined {
    const when = (claims: boolean, fit: Fit) => (claims ? fit : undefined);
    switch (type.kind) {
      case "literal":
        return when(term.termType === "Literal" && term.datatype.value === type.datatype, "exact");
      case "nodeKind":
        return when(isOfKind(term, type.of), "kind");
      case "only":
        return isOfKind(term, type.of) ? this.fit(term, type.value) : undefined;
      case "term":
        return "anything";
      case "enum":
        return when(
          type.values.some((value) => sameTerm(term, value)),
          "exact",
        );
      case "list":
        return when(isNil(term) || follow(this.dataset, FIRST, [term], false).length > 0, "list");
      case "union":
        return this.choose(term, type.members)?.fit;
      case "shape":
        return targetFit(term, shapeNamed(this.model, type.name), this.dataset);
      case "inline":
        return targetFit(term, type.shape, this.dataset);
      case "undescribed":
        return undefined;
    }
  }

  private expected(type: ValueType): string {
    switch (type.kind) {
      case "literal":
        return `a literal of datatype <${type.datatype}>`;
      case "nodeKind":
        return describeKinds(type.of);
      case "only":
        return `${describeKinds(type.of)} that is ${this.expected(type.value)}`;
      case "term":
        return "a term";
      case "enum":
        return `one of ${type.values.map((value) => JSON.stringify(value.value)).join(", ")}`;
      case "list":
        return `an RDF list of ${this.expected(type.member)}`;
      case "union":
        return type.members.map((member) => this.expected(member)).join(", or ");
      case "shape":
        return `a node for ${type.name}${describeTargets(shapeNamed(this.model, type.name))}`;
      case "inline":
        return `a node for an anonymous shape${describeTargets(type.shape)}`;
      case "undescribed":
        return `a node for <${type.iri}>, which the shapes file does not describe`;
    }
  }
}

/**
 * What `toJSON` returns: the same values, with each mapped object copied.
 * One that is already being written further up has only `$shape` and
 * `$node`, so a cycle ends there. So has a named node whose shape is being
 * written further up, for whatever node: its name says which it is, and
 * without this a node is written once for every way to it.
 */
function plain(value: unknown, above: readonly Mapped[]): unknown {
  if (Array.isArray(value)) return value.map((each) => plain(each, above));
  if (!isMapped(value)) return value;
  const shape = makers.get(value);
  const stop =
    value.$node.termType === "BlankNode"
      ? above.includes(value)
      : above.some((each) => makers.get(each) === shape);
  if (stop) return { $shape: value.$shape, $node: value.$node };
  const below = [...above, value];
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, plain(each, below)]));
}

/** The value nodes of a path: every node reached from `starts`, once each. */
function follow(dataset: DatasetCore, path: Path, starts: Term[], backwards: boolean): Term[] {
  switch (path.kind) {
    case "predicate": {
      const predicate = namedNode(path.iri);
      return distinct(
        starts.flatMap((start) =>
          backwards
            ? [...dataset.match(null, predicate, start)].map((quad) => quad.subject)
            : // A literal has no outgoing triples.
              start.termType === "Literal"
              ? []
              : [...dataset.match(start, predicate, null)].map((quad) => quad.object),
        ),
      );
    }
    case "inverse":
      return follow(dataset, path.path, starts, !backwards);
    case "sequence":
      return (backwards ? [...path.paths].reverse() : path.paths).reduce(
        (nodes, part) => follow(dataset, part, nodes, backwards),
        starts,
      );
    case "alternative":
      return distinct(path.paths.flatMap((option) => follow(dataset, option, starts, backwards)));
    case "zeroOrOne":
    case "zeroOrMore":
    case "oneOrMore": {
      const step = (from: Term[]) => follow(dataset, path.path, from, backwards);
      if (path.kind === "zeroOrOne") return distinct([...starts, ...step(starts)]);
      return closure(path.kind === "zeroOrMore" ? starts : step(starts), step);
    }
  }
}

/** `seed` plus everything reachable from it by repeating `step`. Terminates on cycles. */
function closure(seed: Term[], step: (from: Term[]) => Term[]): Term[] {
  const reached = distinct(seed);
  const seen = new Set(reached.map(termKey));
  for (let frontier = reached; frontier.length > 0;) {
    frontier = step(frontier).filter((term) => !seen.has(termKey(term)));
    for (const term of frontier) seen.add(termKey(term));
    reached.push(...frontier);
  }
  return reached;
}

const termKey = (term: Term) =>
  term.termType === "Literal"
    ? `${term.value} ${term.datatype.value} ${term.language}`
    : `${term.termType} ${term.value}`;
const distinct = (terms: Term[]) => [
  ...new Map(terms.map((term) => [termKey(term), term])).values(),
];

function literalValue(term: Literal, as: Representation, fail: Fail): unknown {
  const invalid = (what: string) => fail(`${describeTerm(term)} is not a valid ${what}`);
  switch (as) {
    case "string":
      return term.value;
    case "integer":
    case "decimal":
    case "double":
      return numberOf(term.value, as) ?? invalid("number");
    case "boolean":
      if (term.value === "true" || term.value === "1") return true;
      if (term.value === "false" || term.value === "0") return false;
      return invalid("boolean");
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

const isNode = (term: Term) => term.termType === "NamedNode" || term.termType === "BlankNode";
const isNil = (term: Term) => term.termType === "NamedNode" && term.value === RDF + "nil";

/**
 * The ways a union member can claim a term, from the closest. A literal of the
 * member's datatype, one of its enumerated values or a node whose type is its
 * target class is exact. A node whose type is a subclass of the target class
 * is inherited. The rest say less each: that the term is a list, a kind of
 * term, a node, or nothing at all.
 */
const FITS = ["exact", "inherited", "list", "kind", "node", "anything"] as const;
type Fit = (typeof FITS)[number];

function targetFit(
  term: Term,
  { targetClasses }: ShapeModel,
  dataset: DatasetCore,
): Fit | undefined {
  if (!isNode(term)) return undefined;
  if (targetClasses.length === 0) return "node";
  // A class is an IRI. A literal that spells one is not it.
  const targeted = (classes: Term[]) =>
    classes.some((cls) => cls.termType === "NamedNode" && targetClasses.includes(cls.value));
  const types = follow(dataset, TYPE, [term], false);
  if (targeted(types)) return "exact";
  const above = follow(dataset, { kind: "oneOrMore", path: SUBCLASS_OF }, types, false);
  return targeted(above) ? "inherited" : undefined;
}

const isOfKind = (term: Term, kinds: readonly NodeKind[]) =>
  kinds.some((kind) => kind === term.termType);

const KIND_NAMES: Record<NodeKind, string> = {
  NamedNode: "an IRI",
  BlankNode: "a blank node",
  Literal: "a literal",
};
/** `an IRI or a blank node` */
const describeKinds = (kinds: readonly NodeKind[]) =>
  kinds.map((kind) => KIND_NAMES[kind]).join(" or ") ||
  "any kind of term the shape allows, which is none";

function sameTerm(term: Term, value: EnumValue): boolean {
  if (value.kind === "iri") return term.termType === "NamedNode" && term.value === value.value;
  return (
    term.termType === "Literal" &&
    term.value === value.value &&
    term.datatype.value === value.datatype &&
    term.language === value.language
  );
}

/** Stops the mapping unless what was found is within the bounds. `of` names what was counted. */
function checkCount(found: number, { min, max }: Bounds, of: string, fail: Fail): void {
  if (found >= min && found <= (max ?? Infinity)) return;
  const expected =
    min === max
      ? `exactly ${min} ${of}(s)`
      : max === null
        ? `at least ${min} ${of}(s)`
        : min === 0
          ? `at most ${max} ${of}(s)`
          : `${min} to ${max} ${of}s`;
  fail(`expected ${expected}, found ${found}`);
}

function describeTerm(term: Term): string {
  if (term.termType === "Literal") return `${JSON.stringify(term.value)}^^<${term.datatype.value}>`;
  return term.termType === "BlankNode" ? `_:${term.value}` : `<${term.value}>`;
}

function describeTargets({ targetClasses }: ShapeModel): string {
  return targetClasses.length > 0
    ? ` (an instance of ${targetClasses.map((cls) => `<${cls}>`).join(" or ")})`
    : "";
}

/** A minimal RDF/JS NamedNode, so the runtime needs no data factory. */
function namedNode(value: string): NamedNode {
  return {
    termType: "NamedNode",
    value,
    equals: (other) => other?.termType === "NamedNode" && other.value === value,
  };
}
