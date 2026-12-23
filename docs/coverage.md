# Coverage

A tick means the mapper supports the stated behavior today. For a mapped
property that includes both its generated type and runtime conversion,
which happens when the object is constructed.

An empty box marks a mapping or tooling gap. Checks that only establish
conformance are listed [separately](#external-validation).
Section numbers refer to the [SHACL specification](https://www.w3.org/TR/shacl/).

## SHACL Core

### Shapes and targets (§2)

- [x] Node shapes declared with `rdf:type sh:NodeShape`
- [x] Node shapes that are only referenced (`sh:node`, members of `sh:or`)
- [x] A reference to a named shape that is the subject of no triple, as a type error at the reference
- [ ] Node shapes with neither a type nor a reference
- [x] `sh:targetClass`, several per shape. Both `all()` and `safeAll()` include instances of subclasses via `rdfs:subClassOf` in the data. Each target appears once
- [x] Implicit class targets (a shape that is also an `rdfs:Class`)
- [ ] `sh:targetNode`, `sh:targetSubjectsOf`, `sh:targetObjectsOf`. `all()` and `safeAll()` do not find these targets, and the shape's doc comment lists them as omitted
- [x] `sh:deactivated` on property shapes, including nested ones that would make a value a list
- [ ] `sh:deactivated` on node shapes
- [x] `sh:class` directly on a node shape. Every node mapped with the shape is checked, including the one given to `from()`
- [ ] Other constraints directly on a node shape (`sh:datatype`, `sh:in`, `sh:nodeKind`, …). The shape's doc comment lists them as omitted. For `sh:or` and `sh:xone` see [below](#logical-46)

### Property shapes and paths (§2.3)

- [x] `sh:property` with named (shared) and inline property shapes
- [x] The counts of every property shape on a path hold for each property on that path, and for the members of a list. A property shape with only a path and counts is no property itself
- [ ] Other property shapes that share a path, as one property. Each is a property of its own, with a number
- [x] `sh:property` inside a property shape. The values are objects with those properties, where no other constraint decides the type
- [x] Predicate paths
- [x] Inverse paths
- [x] Sequence paths
- [x] Alternative paths
- [x] `sh:zeroOrMorePath`, `sh:oneOrMorePath`, `sh:zeroOrOnePath`
- [x] RDF lists as ordered arrays
- [x] `sh:minCount`, `sh:maxCount` on the members of a list count its distinct members, so one that is repeated counts once. A positive minimum types the list as `readonly [T, ...T[]]`

A list is recognised by a nested property shape whose path is
`( [ sh:zeroOrMorePath rdf:rest ] rdf:first )`, which types the members. It
is read cell by cell, so order and duplicates are kept. A list that is not
well formed fails the root. SHACL accepts one, unless a shape for lists is
stated as well, since a path only yields the values it reaches.

A path yields each reachable node once. A path that is not a single
predicate has no obvious name, so its property shape needs `sh:name`;
without one it is left out, and the interface gets a `// Skipped:` comment.

### Names and documentation

- [x] `sh:name` as the property name, else the path's local name
- [x] Distinct predicates with the same local name fall back to the predicate as written, such as `dc:title`
- [x] Repeated properties are numbered with every name known, so a number is never another field's name
- [x] `rdfs:label` of a node shape in its doc comment
- [x] `sh:description` in the property's doc comment, before its path
- [ ] Language-tagged `sh:name` (the first literal is used)
- [ ] `sh:order`, `sh:group`, `sh:defaultValue`

### Value type (§4.1)

- [x] `xsd:string` and `xsd:anyURI` as strings, without checking URI syntax
- [x] `xsd:boolean` and common numeric types with lexical checks
- [x] `xsd:dateTime` and `xsd:dateTimeStamp` as `Date`. A dateTime without a timezone is read as UTC. A dateTimeStamp must include a timezone
- [x] `sh:datatype rdf:langString`
- [x] Any other `sh:datatype`, as an RDF/JS `Literal`. The lexical form is not checked
- [ ] `xsd:date`, `xsd:time`, `xsd:gYear`, durations as something better than a `Literal`
- [ ] Integers beyond `Number.MAX_SAFE_INTEGER`
- [x] `sh:class` maps to the shape when exactly one shape targets the class
- [x] `sh:class` with zero or multiple target shapes maps to `IRI | BlankNode`, or to the one that `sh:nodeKind` allows
- [x] Every value of `sh:class` is checked against `rdf:type` and `rdfs:subClassOf` in the dataset, whatever decides the type. The dataset has to hold those triples
- [x] `sh:nodeKind`, all six kinds. An IRI becomes a string and a blank node or literal stays an RDF/JS term. The kind narrows the `sh:class` fallback above. With a shape, datatype, list, enumeration or union it adds a kind check to the selected representation

### Cardinality (§4.2)

- [x] `sh:minCount` and `sh:maxCount` count distinct value nodes on mapped paths. Counts on nested list members are tracked above.
- [x] On mapped properties and list members, each count must be a literal with an integer lexical form and a value from zero through `Number.MAX_SAFE_INTEGER`. The mapper checks the text regardless of datatype. It accepts `"2"^^xsd:string` and rejects `2.0` and `2e0`
- [x] Each count accepts one distinct RDF term. Repeating the same triple has no effect. Both `sh:maxCount 1, 2` and `sh:maxCount 1, "many"` fail during compilation in either order

### Logical (§4.6)

- [x] `sh:or` of shapes, datatypes, or both
- [x] `sh:xone` maps to a union with the same member selection as `sh:or`
- [x] Union selection tries an exact datatype, enumerated value or direct class first. A shape's classes are all of its `sh:class`, or without any, one of its `sh:targetClass`. Then come inherited classes, lists, node kinds, targetless shapes and finally `Term`. Declaration order breaks ties. A failure in the selected member fails the root
- [x] A member of `sh:or` that is a list
- [x] A named shape that is only an `sh:or` or `sh:xone` of node shapes is a union with a name and the four methods. It may lead back to itself through a property. One that contains itself directly is a `shacl2` error
- [ ] A name for a union with a literal, enumeration or list among its members. It is written out where it is used
- [ ] `sh:or` or `sh:xone` beside `sh:property` on a node shape. The shape's doc comment lists it as omitted
- [ ] `sh:and`

### Shape-based (§4.7)

- [x] `sh:node` to a named shape, including recursion
- [x] `sh:node` to a blank-node shape, as an inline object type
- [x] A blank-node shape or constraint that contains itself ends in `Term` there, which the doc comment says

### Other (§4.8)

- [x] `sh:in` with literals and IRIs maps to an enumeration
- [x] A numeric member of `sh:in` is a literal type when finite, and `number` for `INF`, `NaN` and overflow
- [x] A boolean member of `sh:in` is `true` or `false`, and `boolean` when its lexical form is not valid. No value matches such a member

The doc comments of shapes and properties list constraints omitted from
the type, including extra values of a deciding constraint.

## External validation

Use a separate validator for these checks. The mapper may use a constraint
to choose a representation without testing full conformance.

- **Class and datatype (§4.1).** Class membership inferred by anything but
  `rdfs:subClassOf`, and bounds on derived integers. The mapper represents
  supported integer types as numbers.
- **Value ranges and strings (§§4.3–4.4).** Inclusive and exclusive
  bounds, length limits, patterns, flags, language filters and unique
  language tags.
- **Property pairs (§4.5).** `sh:equals`, `sh:disjoint`, `sh:lessThan`
  and `sh:lessThanOrEquals`.
- **Logical and shape checks (§§4.6–4.7).** Whether at least one
  (`sh:or`) or exactly one (`sh:xone`) member conforms, `sh:not` and
  qualified value counts.
- **Other constraints (§4.8).** `sh:closed`, `sh:ignoredProperties` and
  `sh:hasValue`. The mapper currently derives no type from `sh:hasValue`.
- **Reporting (§2).** `sh:severity` and `sh:message`.

### Where the two differ

On the graph of the ORG website, the mapper and [Jena](https://jena.apache.org/)
agreed on all 2,534 pairs of a shape and a target. They differ on these changes to it:

| Change                                           | Jena    | Mapper                        |
| ------------------------------------------------ | ------- | ----------------------------- |
| A list that forks, or is not a list              | Passes  | Rejects, as not well formed   |
| A value of a union, with no triples of its own   | Passes  | Rejects, as outside the union |
| A predicate that a closed shape does not declare | Rejects | Maps                          |
| Two properties that `sh:equals` says are equal   | Rejects | Maps                          |

## Beyond SHACL Core

- SHACL-SPARQL (`sh:sparql`, custom constraint components) is out of scope.
- [ ] Shapes split over several files (`owl:imports`). Until then, a reference to a shape in another file is a type error

## Mapper and tooling

- [x] `initialize`, `openProject`, `transform`, `closeProject`
- [x] UTF-16 positions when offered, otherwise UTF-8 if offered. An empty or unsupported set of encodings gives JSON-RPC error `-32602`
- [x] The server distinguishes unknown methods (`-32601`), invalid parameters it reads (`-32602`) and unexpected transform failures (`-32603`). It accepts subsequent requests after these errors
- [ ] Recovery from invalid JSON or missing `Content-Length`. Either can terminate the server
- [x] Turtle syntax errors as diagnostics at the offending token
- [x] Invalid counts produce a `shacl2` diagnostic during type checking and a `SchemaError` on import. A value with no token of its own, such as a list, is reported at its property shape when available
- [x] Source ranges cover multiline literals, individual list members and the first occurrence of a repeated triple
- [ ] A labelled blank node has no position. A property shape written as one sorts after the others, and an error in it that has no other place is reported at the start of the file
- [x] Type errors in the generated module reported at the Turtle position, tested against `tsc`
- [x] Span mappings for shape and property names
- [x] Go-to-definition and hover, tested against `tsc --lsp`
- [x] Node loader (`--import shacl-content-mapper/register`)
- [ ] Rename (excluded on purpose)
- [ ] Navigation into properties of inline shapes (mapped, untested)
- [ ] Mapper options from `tsconfig.json`
- [ ] `dynamicConfig` and `watchedFiles`
- [ ] A bundler plugin
- [ ] An editor extension that hands `.ttl` files to the TypeScript language server
- [ ] Arbitrarily deep shape nesting. Model construction is recursive and can exhaust the JavaScript stack

## Runtime

- [x] Eager snapshots with shared objects, each node read once per call. The mapping queue handles deep chains of data nodes
- [x] `from()` and `all()` throw on the first failure. `safeFrom()` returns a nonempty error tuple on failure with every failure it comes to, and `safeAll()` returns those of every failed root alongside successful values. The number of errors has no limit
- [x] JSON stops at cycles and shortens named nodes when their shape repeats. See the [serialization rules](../README.md#shapes)
- [ ] Serialization of arbitrarily deep blank-node chains. `toJSON` recurses and dense graphs of blank nodes can produce large output
