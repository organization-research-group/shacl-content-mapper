# Plan

> **A successful mapping gives you a fully materialized, type-safe object.**
> The mapper checks everything it needs to construct the generated TypeScript
> representation. Follow SHACL semantics wherever possible and document
> any differences. Mapping success makes no claim about SHACL conformance.

The four mapping methods check data as it enters the application.
Whole-graph validation and SHACL-SPARQL stay outside the library.
See the [README comparison](../README.md#mapping-and-shacl-validation)
and [current coverage](coverage.md).

**Next up is the [ORG website migration](#phase-2-org-website-migration).**
The mapping work and the compiler and runtime reorganization are complete.
Start by recording the existing site's output for a small set of meetings
and citations.

## Phase 1. Mapping and types (complete)

### 1. Eager mapping

All four methods construct the same objects. See the [API table](../README.md#shapes)
and the [result types](../src/runtime/errors.ts). The single-node
methods map the supplied node directly. Batch methods select distinct
targets, including those that will fail. With 99 good books and one malformed
book, `all` throws and `safeAll` returns 99 books plus one error. After
`safeFrom` fails, `errors[0]` is always present.

[Mapping](../src/runtime/mapping.ts) registers each object by shape
and RDF term before queuing its properties. This preserves cycles without
recursing down a chain of data nodes. Only a successful root contributes
new objects to the shared cache. A failed root discards its new objects
and caches the failure along the path back to that root. Later roots
reuse the cause and get their own error paths. The safe methods propagate
unexpected exceptions.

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
  nonempty lists, node kinds and the fallback for `sh:class`.
- [Gears](../test/acceptance/gears.ts) exercise subclasses in batch
  selection and union narrowing.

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
narrowed by any node-kind restriction. Class membership remains a separate
validation concern. So does `sh:hasValue`, which by itself cannot determine
the other values of an array.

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

<a id="later-migration-of-org_website"></a>

## Phase 2. ORG website migration

Use the [ORG website](https://github.com/organization-research-group/org_website)
as the first application of the mapper. The baseline below is the site's
commit `68bda4b`. Keep the mapper's synthetic fixtures independent of the
site checkout.

1. Capture representative meeting and citation output from `src/meetings.js`
   and `src/bibliography.js`. Keep a small data extract, a copy of the site's
   shapes and the failing cases below as regression fixtures.
2. Adapt the shapes and test the expected fields through both the mapper
   and the loader. Compare the targets of `MeetingShape` with the objects
   of `org:meeting` selected by the current site.
3. Run `MeetingShape.safeAll()` on the joined graph. Record failures by
   root and repair the data before switching the build to `all()`.
4. Replace the converters and compare the generated site and citation
   fields with the baseline. Keep independent SHACL validation in `make check`.

### Shapes

- Add `:AuthorList` and `:EditorList` to the site's shapes file, for
  `bibo:authorList` and `bibo:editorList`.
- Add `:ReportShape` targeting `bibo:Report` to the `lode:involved` union
  for `Bajohr2025`, `DSouza2026` and `Liu2026`.
- Add `sh:maxCount 1` where a value is single. Remove `sh:optional`, which
  has no effect on a property shape.
- Describe the schedule and posted links as lists. Allow schedule entries
  such as `[ dc:description "No meeting." ]` alongside readings. Give the
  meeting date the name `date`, the datatype `xsd:dateTimeStamp` and the
  path `( lode:atTime time:hasBeginning time:inXSDDateTimeStamp )`.
  Require exactly one date so the mapped field is a `Date`.
- Include reports in the schedule union. Put the targetless note shape
  last and require one `dc:description`. Limit the schedule and posted
  links to one list each. Keep `lode:atTime` in `sh:ignoredProperties` on
  the closed meeting shape because the date field uses a sequence path.

### Acceptance cases

- For 2026-05-29 in `meetings.ttl`, expect 14:00 UTC and a schedule with
  the report `:reading:DSouza2026` and its eight authors in citation order.
- With both declarations of 2020-08-21, expect `safeFrom` to report two
  schedules where only one is allowed. In a separate case with a single
  schedule, check that the six posted links retain their order.
- Follow `:reading:Collier2008` from `readings.ttl` to
  `:volume:Adriaans2008` in `volumes.ttl`. Check the edited volume and the
  order of its two editors.
- Map a meeting involving `:reading:Wakkary2017`. Its only type is
  `org:Reading`, so no member of the `lode:involved` union matches.
  Check that the error identifies the meeting and the failing property.
  Test the schedule separately with that reading only in the list. The
  targetless note shape wins by default, so expect an error identifying
  the reading, the selected note shape and the missing `dc:description`.
- For the inline issue in `:reading:Verhoeven2014`, expect two people in
  `editorList` and an empty `editor` array. Both fields are well typed.
  The site checks agreement between the properties separately.

### Site validation

The site's current `make check` runs its SHACL CLI separately on each data
file. Make it depend on `graph.ttl` and check that joined graph against
the renamed `.shapes.ttl` file so cross-file references resolve.

Keep the author and editor list checks on `org:Reading`. Also check editor
lists on every shape using `:Editor`, including edited volumes, issues and
proceedings that lack the `org:Reading` type. The site can express the
checks in Core SHACL with `sh:equals`. For example, the following property
compares the set of list members with the creators. It adds no field to
the mapped object.

```turtle
sh:property [
  sh:path ( bibo:authorList [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ;
  sh:equals dc:creator
]
```

### Data prerequisites for the site build

Before switching the build to `MeetingShape.all()`, run `safeAll()` on
the joined graph and report every failed meeting. Fix the data and repeat
until all meetings map. One broken shared node can fail several meetings.
Keep the negative test cases in the fixture.

At `68bda4b`, the site's `org:meeting` links and the `org:Meeting` class
identify the same 465 nodes. Checking only schedules and `lode:involved`
types identifies at least seven meetings that would fail under the
proposed shapes, even with `:ReportShape` added. The full mapping run
may reveal more.

- Reconcile duplicate schedules on 2018-06-15, 2020-08-21, 2022-02-11
  and 2022-06-03. Even the repeated entry for 2018-06-15 creates two list
  heads. On 2022-02-11 one entry says "No meeting." and the other lists
  two readings.
- Resolve `:reading:Askey2017`, `:reading:Wakkary2017` and
  `:reading:Poitou1997` for the meetings on June 2, 23 and 30 of 2017,
  respectively. All three are typed only `:Reading` and the last two have
  no other properties.

The separate site validation check also needs the missing editors on the
issue in `:reading:Verhoeven2014`. This does not block mapping.

### Code

- Move to TypeScript 7.1 and ES modules. Use the `.shapes.ttl` extension,
  register the mapper in `tsconfig.json`, check with `--runExternalCode`
  and run the build with `--import shacl-content-mapper/register`. Update
  the Makefile's `SITE_SCRIPTS` dependencies to include the TypeScript and
  Turtle modules so a change to either rebuilds the site.
- Replace the `getFirstObject` helpers in `src/rdf.js` with mapped fields.
- Use mapped dates, schedules and links in `src/meetings.js`.
  Keep `makeSubgraphFrom` for queries about the graph.
- Rewrite the converters in `src/bibliography.js` as direct code over typed
  objects. Compare the citation fields with the fixture before removing
  the field tables and their interpreter.

## Phase 3. Files, configuration and tooling

Revisit these priorities after the migration.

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
