# Plan

> **A successful mapping gives you a fully materialized, type-safe object.**
> The mapper checks everything it needs to construct the generated TypeScript
> representation. Follow SHACL semantics wherever possible and document
> any differences. Mapping success makes no claim about SHACL conformance.

The four mapping methods check data as it enters the application.
Whole-graph validation and SHACL-SPARQL stay outside the library.
See the [README comparison](../README.md#mapping-and-shacl-validation)
and [current coverage](coverage.md).

The mapping work, the compiler and runtime reorganization and both parts of the
[ORG website experiment](#phase-2-org-website-experiment-complete) are complete.
**Next up** is what the second part found missing: one property from two property
shapes with the same path.

## Phase 1. Mapping and types (complete)

### 1. Eager mapping

All four methods construct the same objects. See the [API table](../README.md#shapes)
and the [result types](../src/runtime/errors.ts). The single-node
methods map the supplied node directly. Batch methods select distinct
targets, including those that will fail. With 99 good books and one that has
two titles and no publisher, `all` throws and `safeAll` returns 99 books plus
two errors. After `safeFrom` fails, `errors[0]` is always present, and is what
`from` throws.

[Mapping](../src/runtime/mapping.ts) registers each object by shape
and RDF term before queuing its properties. This preserves cycles without
recursing down a chain of data nodes. A value that does not fit is noted
with its object, and the reading goes on. Once the queue is empty, an object
is sound if it has no flaw and leads to none. A later root uses sound objects
as they are. For any other it follows the same links to the flaws, and gets
its own error paths. The safe methods propagate unexpected exceptions.

Completed objects, array properties and language strings are frozen. Copy
dates before changing them. RDF/JS terms come directly from the dataset.
Reading, spreading or serializing a snapshot makes no further queries.

### 2. Type inference

[The compiler](../src/compile/shacl.ts) derives a value type and its
omitted constraints in one traversal. It reserves a named shape before
building its properties. A recursive inline expression falls back to `Term`
on the active branch and gets a note in the generated documentation.
Sibling uses and separately named shapes can expand it independently.

[Property naming](../src/compile/names.ts) reserves all resolved
names before numbering duplicates. For `ex:title`, `ex:title`, `ex:title2`,
the repeated name becomes `title3`. A deactivated property is excluded
from naming, list detection and nested mapping. The emitter and runtime
share literal conversions, including non-finite numbers in `sh:in`.

### 3. JSON serialization

`toJSON` stops at a cycle. It also shortens a named node to `$shape` and
`$node` when the same shape occurs further up. A book's authors appear
in full and their books are references. A widget's named parts are
references even in a tree. Distinct blank nodes expand in full, so dense
blank-node graphs can still produce large output.

### 4. End-to-end acceptance tests

The [acceptance tests](../test/acceptance.test.ts) type-check and
run the same consumers through the built mapper and Node loader.

- [Widgets](../test/acceptance/widgets.ts) cover sequence paths,
  repeated steps, identity through `part` and `partOf`, and two roots that
  fail through one maker and succeed after a repair. A lowercase label
  still maps despite its pattern.
- [Orders](../test/acceptance/orders.ts) cover nested properties,
  nonempty lists, node kinds, and `sh:class` on a shape and on a property
  whose class no shape targets.
- [Gears](../test/acceptance/gears.ts) exercise subclasses in batch
  selection and union narrowing.
- [Readings](../test/acceptance/readings.ts) use a union by its
  name, as a type, in a list and in another union.

### 5. Nested properties and list counts

A nested list-member path takes precedence. Otherwise the compiler tries
`sh:node`, `sh:or`, `sh:xone`, `sh:in`, `sh:datatype` and `sh:class` in
order, then groups remaining active nested properties into an inline
shape if none of those decides the type.

[List counts](../README.md#lists) apply to distinct RDF terms before
conversion. The returned array preserves order and duplicates. A positive
member minimum gives `readonly [T, ...T[]]`. An absent optional list has
no members to check, while an empty list must meet the minimum.

### 6. Property types and documentation

`sh:description` starts the generated property comment. All six
`sh:nodeKind` values are supported. A unique shape targeting the class
in `sh:class` supplies the type. Otherwise the value is `IRI | BlankNode`,
narrowed by any node-kind restriction. Either way each value must be an
instance. `sh:hasValue` remains a separate validation concern, since by
itself it cannot determine the other values of an array.

### 7. Unions and subclasses

`all()`, `safeAll()` and [union selection](../src/runtime/unions.ts)
follow `rdfs:subClassOf` in the dataset and stop on cycles. Direct class
matches outrank inherited ones. Declaration order breaks ties regardless
of inheritance distance. Selection is final for both `sh:or` and `sh:xone`.
If the chosen member fails to map, the root fails too.

## Phase 1.5. Internal organization (complete)

The [source layout](../README.md#layout) separates the compiler from the
parser-free runtime. Both use the same JSON model. The compiler reads
SHACL declarations in `compile/declarations.ts` and chooses types in
`compile/shacl.ts`. The public runtime exports remain in `runtime.ts`.

The compiler reports invalid counts before mapping. Source ranges cover
multiline literals, list members and the first occurrence of repeated
triples. The server negotiates position encodings and distinguishes
invalid requests from transform failures. The [coverage notes](coverage.md#mapper-and-tooling)
track remaining limits.

## Phase 2. ORG website experiment (complete)

Use the [ORG website](https://github.com/organization-research-group/org_website)
to test whether one SHACL file can serve both validation and the TypeScript
objects its renderers need. It can. A small typed implementation gave the same
output as the site's JavaScript.

The second part moved the whole site to the mapper, so that its shapes are the
only description of its model.

## Phase 3. Files, configuration and tooling

Revisit these priorities after the experiment.

- Follow `owl:imports` and report dependencies as `watchedFiles`. Make the
  same shapes available to the compiler and loader.
- Start options with the naming strategy. The loader needs a way to read
  what the compiler passes to the mapper.
- Add a Vite plugin, then an editor extension that hands `.ttl` files to
  the TypeScript language server.
- Revisit `sh:and`, constraints on node shapes and the other target types
  for what they can add to generated types and mapped values.

### Open questions

- Should an unnamed complex path ever get a field automatically?
