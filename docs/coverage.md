# Coverage

The mapper checks every mapped property before returning an object.
A book fails to map if its publisher is missing a required name, even if
the application only reads the title.

A checked box means the mapper supports the behavior described. An empty
box marks a limitation. [External validation](#external-validation) lists
checks that belong to a SHACL validator. Section numbers refer to the
[SHACL specification](https://www.w3.org/TR/shacl/).

## SHACL Core

### Shapes and targets (§2)

- [x] Node shapes declared with `a sh:NodeShape` or referenced by another shape
- [x] One or more `sh:targetClass` values per shape
- [x] Implicit class targets for node shapes that are also `rdfs:Class` instances
- [x] `sh:class` on node shapes
- [x] `sh:deactivated` on property shapes, including nested properties
- [ ] Discovering node shapes with neither a declaration nor a reference
- [ ] `sh:targetNode`, `sh:targetSubjectsOf` and `sh:targetObjectsOf`
- [ ] `sh:deactivated` on node shapes
- [ ] `sh:datatype`, `sh:in` and `sh:nodeKind` directly on object shapes
- [ ] Loading shapes from other files with `owl:imports`

`sh:targetClass` selects the roots for `all()` and `safeAll()`. Both methods
include subclass instances and return each successful target once. A shape
without target classes has no batch results.

`sh:class` requires class membership, including for nodes passed directly to
`from()` or `safeFrom()`. The mapper looks for `rdf:type` and `rdfs:subClassOf`
in the dataset. If the class hierarchy lives in a separate file, load its
triples into the same dataset.

### Property shapes and paths (§2.3)

- [x] Named and inline property shapes
- [x] Predicate, inverse, sequence and alternative paths
- [x] `sh:zeroOrMorePath`, `sh:oneOrMorePath` and `sh:zeroOrOnePath`
- [x] Nested properties as inline objects when no other constraint determines the type
- [x] Combined counts for property shapes on the same path
- [ ] Combining other constraints from several property shapes into one field

A path returns each reachable node once. A complex path needs `sh:name` to
generate a field. An unnamed property shape can still supply counts for a
named field on the same path.

For example, this sequence path gives a record an `artistName: string`
field by following two predicates in the [music data](../example/data.ttl).

```turtle
sh:property [
    sh:path ( foaf:maker foaf:name ) ;
    sh:name "artist name" ;
    sh:datatype xsd:string ;
    sh:minCount 1 ; sh:maxCount 1
]
```

To infer a field's type, the compiler first looks for a [list member
path](#rdf-lists). Otherwise it uses the first available constraint in
the sequence `sh:node`, `sh:or`, `sh:xone`, `sh:in`, `sh:datatype`, `sh:class`.
If none applies, nested properties define an inline object. Class and
node kind checks still apply when another constraint determines the type.
An unconstrained value keeps its RDF/JS `Term` type.

### Names and documentation

- [x] Camel-case field names from `sh:name` or the predicate's local name
- [x] `rdfs:label` in shape documentation and `sh:description` in property documentation
- [x] Comments listing skipped properties, unsupported targets and unused constraints
- [ ] Choosing a language for `sh:name` when several labels exist. The mapper uses the first
- [ ] `sh:order`, `sh:group` and `sh:defaultValue`

If two paths request the same name, the compiler tries their local names,
then their spelling in Turtle. For example, `dc:title` and `schema:title`
become `book["dc:title"]` and `book["schema:title"]`. Changing a prefix can
therefore change a field name. The compiler reserves all names before
numbering duplicates, so `title`, `title`, `title2` become `title`, `title3`, `title2`.

### Value types (§4.1)

The mapper checks the datatype IRI before converting a literal.

| Datatype                                 | TypeScript type  | Conversion                                    |
| ---------------------------------------- | ---------------- | --------------------------------------------- |
| `xsd:string`, `xsd:anyURI`               | `string`         | Preserve the text without checking URI syntax |
| `xsd:boolean`                            | `boolean`        | Accept `true`, `false`, `1` and `0`           |
| Integer types listed below               | `number`         | Check integer syntax                          |
| `xsd:decimal`, `xsd:double`, `xsd:float` | `number`         | Check numeric syntax                          |
| `xsd:dateTime`                           | `Date`           | Assume UTC when the timezone is absent        |
| `xsd:dateTimeStamp`                      | `Date`           | Require a timezone                            |
| `rdf:langString`                         | `LangString`     | Keep the text and language tag                |
| Other datatypes, including `xsd:date`    | RDF/JS `Literal` | Preserve the original term                    |

The mapper converts `xsd:integer`, `xsd:int`, `xsd:long`, `xsd:short`,
`xsd:nonNegativeInteger` and `xsd:positiveInteger` to JavaScript numbers.
Large integers can lose precision. Float and double also accept infinities
and `NaN`. For datatypes returned as RDF/JS literals, the mapper skips
lexical checks.

The mapper supports all six `sh:nodeKind` restrictions on property values.
With `sh:nodeKind` alone, an IRI becomes a string. Blank nodes and literals
remain RDF/JS terms. When another constraint supplies the representation,
the mapper checks the node kind before conversion.

When `sh:class` determines the type, the compiler uses the shape targeting
that class if there is exactly one. Otherwise the type is `IRI | BlankNode`,
which `sh:nodeKind` can narrow.

### Cardinality (§4.2)

The mapper counts distinct RDF terms before conversion. For example,
`"1"^^xsd:integer` and `"01"^^xsd:integer` count as two values even though
both convert to the number `1`.

| Bounds                         | Generated type   |
| ------------------------------ | ---------------- |
| Minimum and maximum both 1     | `T`              |
| Maximum 1, minimum 0 or absent | `T \| undefined` |
| All other bounds               | `readonly T[]`   |

Across property shapes on the same path, the highest minimum and lowest
maximum apply to every field. If `:Title` uses `dc:title`, the following declaration
makes it required without adding another field.

```turtle
sh:property :Title, [ sh:path dc:title ; sh:minCount 1 ]
```

Each property shape may specify one distinct value per count. Repeating
the same triple is harmless. `sh:maxCount 1, 2` is a compilation error.
The mapper accepts literals whose text represents an integer from zero
through `Number.MAX_SAFE_INTEGER`, regardless of datatype. It accepts
`"2"^^xsd:string` and rejects `2.0` and `2e0`.

### RDF lists

The nested path below tells the mapper to read the list in order. The outer
`sh:maxCount 1` makes the list optional, so the generated field is
`authorList: readonly PersonShape[] | undefined`.

```turtle
sh:property [
    sh:path bibo:authorList ;
    sh:maxCount 1 ;
    sh:property [
        sh:path ( [ sh:zeroOrMorePath rdf:rest ] rdf:first ) ;
        sh:node :PersonShape
    ]
]
```

The outer counts apply to list heads. Counts on the nested path apply to
distinct members of each list.

- [x] Ordered arrays that preserve duplicates
- [x] Combined counts across shapes on the member path
- [x] A nonempty tuple type, `readonly [T, ...T[]]`, for a positive member minimum
- [x] Rejection of cycles and cells without exactly one `rdf:first` and one `rdf:rest`

For example, `( :ada :ada )` produces two array entries and satisfies
`sh:maxCount 1` on the member path. An absent optional list skips member
checks. An empty list has zero members and fails a positive minimum.

### Logical constraints (§4.6)

- [x] `sh:or` and `sh:xone` as unions of shapes, datatypes, enumerations or lists
- [x] Named unions of object shapes with the four mapping methods
- [ ] Exporting a union that contains a literal, enumeration or list. These unions appear inline
- [ ] Applying a union alongside `sh:property` on a node shape. The properties define the object
- [ ] `sh:and`

Both union operators select a member before mapping its properties.
The mapper ranks matches from highest to lowest priority.

1. Exact datatype, `sh:in` entry or direct class membership
2. Class membership through `rdfs:subClassOf`
3. RDF list
4. Node kind
5. Object shape without class restrictions or target classes
6. Any RDF term

For an object shape, selection requires every `sh:class` if present.
Otherwise, any of its target classes can match. Declaration order breaks
ties, regardless of subclass distance. If the selected member fails to
map, the root fails too.

For example, [the readings fixture](../test/acceptance/readings.shapes.ttl)
defines a union of books and chapters.

```turtle
:ReadingShape a sh:NodeShape ;
    sh:targetClass ex:Reading ;
    sh:or ( :BookShape :ChapterShape ) .
```

`ReadingShape.safeAll(store)` selects instances of `ex:Reading`. The target
classes on the two member shapes determine whether each result is a
`BookShape` or a `ChapterShape`. Use `$shape` to narrow the union.

```ts
const { values } = ReadingShape.safeAll(store);
for (const reading of values) {
  if (reading.$shape === "BookShape") console.log(reading.title);
  else console.log(reading.in.title, reading.number);
}
```

### Shape references (§4.7)

- [x] `sh:node` references to named shapes, including recursive properties
- [x] Blank-node shapes as inline object types
- [x] A TypeScript error at a named reference if the file contains no triples about that shape

A recursive inline constraint falls back to `Term` at the cycle. The
generated comment records the omission. A named union may refer to itself
through an object property. A cycle of union references without an
intervening object produces a `shacl2` diagnostic.

### Enumerations (§4.8)

- [x] `sh:in` with IRIs and literals
- [x] Literal types for IRIs, strings, finite numbers and valid booleans

Membership uses RDF term identity, including language and direction, before
conversion. `INF`, `NaN` and numeric overflow widen the type to `number`.
An invalid boolean widens the type to `boolean` and fails at runtime.

## External validation

Use a SHACL validator to check conformance. Mapping and validation can
give different answers even when they use the same shapes file.

| Data                                                            | Mapping                     | SHACL validation                                      |
| --------------------------------------------------------------- | --------------------------- | ----------------------------------------------------- |
| A string violates `sh:pattern`                                  | Returns the string          | Rejects the value                                     |
| An extra predicate violates `sh:closed`                         | Ignores the extra predicate | Rejects the node                                      |
| An RDF list cell has two `rdf:rest` values                      | Rejects the list            | The member path alone can still pass                  |
| A node has no type and the union members rely on target classes | Cannot select a member      | Can pass if the node satisfies a member's constraints |

The mapper leaves the following checks to a validator.

- **Datatypes and classes (§4.1)** — bounds on derived integers and inference beyond `rdfs:subClassOf`
- **Ranges and strings (§§4.3–4.4)** — value bounds, lengths, patterns, flags, language filters and unique language tags
- **Property pairs (§4.5)** — `sh:equals`, `sh:disjoint`, `sh:lessThan` and `sh:lessThanOrEquals`
- **Logical and shape constraints (§§4.6–4.7)** — how many union members conform, `sh:not` and qualified counts
- **Other constraints (§4.8)** — `sh:closed`, `sh:ignoredProperties` and `sh:hasValue`
- **Reporting (§2)** — `sh:severity` and `sh:message`

SHACL-SPARQL and custom constraint components are outside the mapper's scope.

## Mapper and tooling

- [x] `initialize`, `openProject`, `transform` and `closeProject`
- [x] UTF-16 source positions when offered, otherwise UTF-8
- [x] Diagnostics and navigation from generated identifiers back to Turtle
- [x] Hover and go-to-definition tested against `tsc --lsp`
- [x] Node loader via `--import shacl-content-mapper/register`
- [ ] Source positions for labeled blank nodes
- [ ] Navigation into inline properties has source mappings but lacks editor tests
- [ ] Mapper options, `dynamicConfig` and `watchedFiles`
- [ ] Bundler and editor plugins

Rename is disabled because changing a generated identifier could corrupt
the Turtle source. See [architecture](architecture.md) for diagnostics,
protocol errors and source positions.

## Runtime

- [x] Fully populated objects with shared references and cycles
- [x] `from()` and `all()` throw the first `ShapeError`
- [x] `safeFrom()` returns a value on success or a nonempty list of errors on failure
- [x] `safeAll()` returns successful targets and all errors for failed targets
- [x] Iterative traversal of deep data graphs
- [x] JSON serialization that stops at cycles
- [ ] Arbitrarily deep shape definitions or blank-node serialization. Both use recursion

Each object has a `$node` (the RDF/JS term) and a `$shape` (the exported
shape name or `null` for an inline shape). Within one call, references
to the same node under the same shape share an object. Reading its fields
afterwards makes no further queries.

The mapper freezes objects, array properties and language strings. Copy
a `Date` before mutating it. RDF/JS terms come directly from the dataset.

During JSON serialization, a named node becomes a `{ $shape, $node }`
reference if its shape already appears higher in the current path. For
example, a book includes its authors in full, but each author's books
appear as references. A blank node expands until the same object recurs.
Dense graphs of blank nodes can produce large JSON documents.
