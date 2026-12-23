// Each mapping call builds a graph of objects. A root can be returned only
// after every reachable object has passed its checks.

import type { DatasetCore, Term } from "@rdfjs/types";
import { shapeOf } from "../ir.ts";
import type {
  Bounds,
  Cardinality,
  Model,
  NamedShape,
  Property,
  Shape as ShapeModel,
  UnionShape,
  ValueType,
} from "../ir.ts";
import {
  ShapeError,
  describeBounds,
  describeInstance,
  describeKinds,
  describeTerm,
  describeTypes,
  expected,
} from "./errors.ts";
import type { Fail, PathSegment, Result } from "./errors.ts";
import { literalValue } from "./literals.ts";
import { TYPE, follow, isNode, isOfKind, listMembers, sameTerm, termKey } from "./paths.ts";
import { missing } from "./classes.ts";
import { choose } from "./unions.ts";

/** An object under construction. Each mapped property becomes an own property. */
type Mapped = { $shape: string | null; $node: Term; [property: string]: unknown };

/** `toJSON` uses this map to recognize mapped objects and detect repeated shapes. */
const makers = new WeakMap<object, ShapeModel>();
const isMapped = (value: unknown): value is Mapped =>
  typeof value === "object" && value !== null && makers.has(value);

/** Cached state for one (shape, node) pair. */
interface Reading {
  readonly shape: ShapeModel | UnionShape;
  /** A union root stores only its name and node here for error reporting. */
  readonly object: Mapped;
  /** Errors on this node, with paths relative to it. */
  readonly flaws: { readonly path: readonly PathSegment[]; readonly reason: string }[];
  /** References to nested objects in traversal order. */
  readonly links: { readonly path: readonly PathSegment[]; readonly to: Reading }[];
  /** After `settle`, true if this object and all its dependencies passed their checks. */
  sound: boolean;
}

/** Location of a value relative to the object being mapped. */
interface Place {
  readonly from: Reading;
  readonly path: readonly PathSegment[];
}

/** Internal exception caught by `attempt` so mapping can continue after a data error. */
class Flaw {
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}
const fail: Fail = (reason) => {
  throw new Flaw(reason);
};

/**
 * One instance per call to `from`, `all`, `safeFrom` or `safeAll`.
 * Batch calls share the object cache across roots. Cache entries include
 * local errors so each root can report its own path to a shared failure.
 */
export class Mapping {
  private readonly model: Model;
  private readonly dataset: DatasetCore;
  /** Index by shape identity, then RDF term. */
  private readonly readings = new Map<ShapeModel, Map<string, Reading>>();
  /** Queue of objects first encountered while mapping the current root. */
  private found: { shape: ShapeModel; reading: Reading }[] = [];

  constructor(model: Model, dataset: DatasetCore) {
    this.model = model;
    this.dataset = dataset;
  }

  /** Build the reachable objects and collect errors before returning the root. */
  root(shape: NamedShape, node: Term): Result<Mapped> {
    this.found = [];
    const { reading, value } = this.start(shape, node);
    // `fill` appends newly discovered objects to this queue. Iterating it keeps
    // the call stack independent of the depth of the data graph.
    for (const each of this.found) this.fill(each.reading, each.shape);
    settle([reading, ...this.found.map((each) => each.reading)]);
    const [first, ...others] = errorsOf(reading);
    return first
      ? { success: false, errors: [first, ...others] }
      : { success: true, value: value as Mapped };
  }

  /** A union returns the selected member's object and uses its own name for selection errors. */
  private start(shape: NamedShape, node: Term): { reading: Reading; value: unknown } {
    if (shape.kind === "object") {
      const reading = this.reading(shape, shape.name, node);
      return { reading, value: reading.object };
    }
    const reading = newReading(shape, { $shape: shape.name, $node: node });
    // Only unions of object shapes have their own mapping methods.
    return { reading, value: this.value(node, shape.value, { from: reading, path: [] }) };
  }

  /** Cache the object before reading its properties so cycles preserve object identity. */
  private reading(shape: ShapeModel, name: string | null, node: Term): Reading {
    const ofShape = this.readings.get(shape) ?? new Map<string, Reading>();
    this.readings.set(shape, ofShape);
    const key = termKey(node);
    const existing = ofShape.get(key);
    if (existing) return existing;

    const object: Mapped = { $shape: name, $node: node };
    // Keep `toJSON` out of object spreads.
    Object.defineProperty(object, "toJSON", { value: () => plain(object, []) });
    makers.set(object, shape);
    const reading = newReading(shape, object);
    ofShape.set(key, reading);
    this.found.push({ shape, reading });
    return reading;
  }

  private fill(reading: Reading, { classes, properties }: ShapeModel): void {
    const { object } = reading;
    const node = object.$node;
    this.attempt({ from: reading, path: [] }, () => {
      const lacking = missing(this.dataset, node, classes);
      // A class mismatch makes further property errors misleading.
      if (lacking.length > 0) fail(this.isNot(node, describeInstance(lacking)));
      for (const property of properties)
        object[property.name] = this.read(property, { from: reading, path: [property.name] });
    });
    // Several roots can share this object.
    Object.freeze(object);
  }

  /** Record data errors at the current path. Let unexpected exceptions propagate. */
  private attempt<Value>({ from, path }: Place, work: () => Value): Value | undefined {
    try {
      return work();
    } catch (thrown) {
      if (!(thrown instanceof Flaw)) throw thrown;
      from.flaws.push({ path, reason: thrown.reason });
      return undefined;
    }
  }

  private value(term: Term, type: ValueType, place: Place): unknown {
    return this.attempt(place, () => this.convert(term, type, place));
  }

  /** Include the node's RDF types in class and union errors. */
  private isNot(term: Term, what: string): string {
    const types = isNode(term) ? follow(this.dataset, TYPE, [term]) : [];
    return `${describeTerm(term)} is not ${what}${describeTypes(term, types)}`;
  }

  private read({ path, cardinality, value }: Property, place: Place): unknown {
    const terms = follow(this.dataset, path, [place.from.object.$node]);
    this.attempt(place, () => checkCount(terms.length, boundsOf(cardinality), "value"));
    const values = terms.map((term) => this.value(term, value, place));
    return cardinality.kind === "many" ? Object.freeze(values) : values[0];
  }

  private convert(term: Term, type: ValueType, place: Place): unknown {
    const mismatch = () => fail(`${describeTerm(term)} is not ${expected(this.model, type)}`);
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
      case "instance": {
        const lacking = missing(this.dataset, term, type.classes);
        if (lacking.length > 0) return fail(this.isNot(term, describeInstance(lacking)));
        return this.convert(term, type.value, place);
      }
      case "term":
        return term;
      case "enum": {
        const match = type.values.find((value) => sameTerm(term, value));
        if (!match) return mismatch();
        return term.termType === "Literal" && match.kind === "literal"
          ? literalValue(term, match.as, fail)
          : term.value;
      }
      case "shape":
      case "inline": {
        if (!isNode(term)) return mismatch();
        const { union, shape, name } = shapeOf(this.model, type);
        if (union) return this.convert(term, union.value, place);
        const reading = this.reading(shape, name, term);
        place.from.links.push({ path: place.path, to: reading });
        return reading.object;
      }
      case "undescribed":
        // A reference to an undefined shape fails for every supplied value.
        return mismatch();
      case "list": {
        const members = listMembers(this.dataset, term);
        if (!members) return fail(`${describeTerm(term)} is not a well-formed RDF list`);
        // Count distinct terms before conversion. The array preserves order and duplicates.
        const distinct = new Set(members.map(termKey)).size;
        this.attempt(place, () => checkCount(distinct, type, "distinct list member"));
        return Object.freeze(
          members.map((member, position) =>
            this.value(member, type.member, { from: place.from, path: [...place.path, position] }),
          ),
        );
      }
      case "union": {
        // Commit to the selected member even if its nested properties fail.
        const chosen = choose(this.model, this.dataset, term, type.members);
        if (!chosen) return fail(this.isNot(term, expected(this.model, type)));
        return this.convert(term, chosen.member, place);
      }
    }
  }
}

const newReading = (shape: ShapeModel | UnionShape, object: Mapped): Reading => ({
  shape,
  object,
  flaws: [],
  links: [],
  sound: true,
});

/**
 * Propagate failures backwards from invalid objects to their dependents.
 * An object cached by a previous root already has a final result.
 */
function settle(readings: readonly Reading[]): void {
  const leadingTo = new Map<Reading, Reading[]>();
  for (const reading of readings)
    for (const { to } of reading.links) {
      const others = leadingTo.get(to);
      if (others) others.push(reading);
      else leadingTo.set(to, [reading]);
    }
  const unsound = [...leadingTo.keys(), ...readings].filter(
    (reading) => !reading.sound || reading.flaws.length > 0,
  );
  for (const reading of unsound) reading.sound = false;
  // Mark dependents on enqueue so shared paths cannot queue them repeatedly.
  for (const reading of unsound)
    for (const other of leadingTo.get(reading) ?? [])
      if (other.sound) {
        other.sound = false;
        unsound.push(other);
      }
  // Later roots only need links to reconstruct paths to errors.
  for (const reading of readings) if (reading.sound) reading.links.length = 0;
}

/** Report each local error once per root, using the first shortest path to its node. */
function errorsOf(root: Reading): ShapeError[] {
  const ways = new Map<Reading, Place | undefined>([[root, undefined]]);
  const errors: ShapeError[] = [];
  // Map iteration visits newly added entries in insertion order, giving breadth-first traversal.
  for (const [reading] of ways) {
    const { $node: node, $shape: shape } = reading.object;
    for (const { path: own, reason } of reading.flaws) {
      const steps = [own];
      for (let way = ways.get(reading); way; way = ways.get(way.from)) steps.push(way.path);
      const path = steps.reverse().flat();
      errors.push(new ShapeError(root.object.$node, { node, shape, path, reason }, own));
    }
    for (const { path, to } of reading.links)
      if (!to.sound && !ways.has(to)) ways.set(to, { from: reading, path });
  }
  return errors;
}

function boundsOf(cardinality: Cardinality): Bounds {
  switch (cardinality.kind) {
    case "one":
      return { min: 1, max: 1 };
    case "optional":
      return { min: 0, max: 1 };
    case "many":
      return cardinality;
  }
}

function checkCount(found: number, bounds: Bounds, of: string): void {
  if (found < bounds.min || found > (bounds.max ?? Infinity))
    fail(`expected ${describeBounds(bounds, of)}, found ${found}`);
}

/**
 * Serialize a repeated shape as a reference for named nodes. This bounds
 * the output for graphs such as books → authors → books. Blank node IDs
 * have little meaning on their own, so expand each blank node until the
 * same object recurs on the current path.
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
