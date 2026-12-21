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
- [x] `sh:targetClass`, several per shape. Used by `all()` and to tell union members apart. Instances of subclasses are included, by `rdfs:subClassOf` in the data, and in a union a node's own class comes before one above it
- [x] Implicit class targets (a shape that is also an `rdfs:Class`)
- [ ] `sh:targetNode`, `sh:targetSubjectsOf`, `sh:targetObjectsOf`
- [x] `sh:deactivated` on property shapes, including nested ones that would make a value a list
- [ ] `sh:deactivated` on node shapes
- [ ] Constraints directly on a node shape (`sh:datatype`, `sh:or`, `sh:in`, … without `sh:property`). Ignored silently

### Property shapes and paths (§2.3)

- [x] `sh:property` with named (shared) and inline property shapes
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
is read cell by cell, so order and duplicates are kept.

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

- [x] `sh:datatype` with `xsd:string`, `xsd:anyURI`, `xsd:boolean`, the common numeric types, `xsd:dateTime`. The lexical form is checked. A dateTime without a timezone is read as UTC
- [x] `sh:datatype rdf:langString`
- [x] Any other `sh:datatype`, as an RDF/JS `Literal`. The lexical form is not checked
- [ ] `xsd:date`, `xsd:time`, `xsd:gYear`, durations as something better than a `Literal`
- [ ] Integers beyond `Number.MAX_SAFE_INTEGER`
- [x] `sh:class` maps to the shape when exactly one shape targets the class
- [x] `sh:class` with zero or multiple target shapes maps to `IRI | BlankNode`, or to the one that `sh:nodeKind` allows. The class itself is not checked
- [x] `sh:nodeKind`, all six kinds. Alone, an IRI is its string and a blank node or literal is the RDF/JS term. Beside another constraint the kind is checked and the type is unchanged

### Cardinality (§4.2)

- [x] `sh:minCount` and `sh:maxCount` count distinct value nodes on mapped paths. Counts on nested list members are tracked above.
- [x] A count that is not a literal with the lexical form of a non-negative integer is an error in the shapes file, on a property and on the members of a list. It is not a mapping failure
- [x] So is a count with more than one value, such as `sh:maxCount 1, 2`. SHACL allows one, and which of two bounds the property would depend on the order they are read in

### Logical (§4.6)

- [x] `sh:or` of shapes, datatypes, or both
- [x] `sh:xone` maps to a union with the same member selection as `sh:or`
- [x] Union precedence. A datatype, enumerated value or target class is matched before a list, an IRI, a targetless shape and `Term`, whatever the order of the members
- [x] A member of `sh:or` that is a list
- [ ] `sh:and`

### Shape-based (§4.7)

- [x] `sh:node` to a named shape, including recursion
- [x] `sh:node` to a blank-node shape, as an inline object type
- [x] A blank-node shape or constraint that contains itself ends in `Term` there, which the doc comment says

### Other (§4.8)

- [x] `sh:in` with literals and IRIs maps to an enumeration
- [x] A numeric member of `sh:in` is a literal type when finite, and `number` for `INF`, `NaN` and overflow
- [x] A boolean member of `sh:in` is `true` or `false`, and `boolean` when its lexical form is not valid. No value matches such a member

Property doc comments list constraints omitted from the type, including
extra values of a deciding constraint.

## External validation

Use a separate validator for these checks. The mapper may use a constraint
to choose a representation without testing full conformance.

- **Class and datatype (§4.1).** Class membership, including inferred
  membership, and bounds on derived integers. The mapper uses target
  classes to choose objects and represents supported integer types as
  numbers.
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

## Beyond SHACL Core

- SHACL-SPARQL (`sh:sparql`, custom constraint components) is out of scope.
- [ ] Shapes split over several files (`owl:imports`). Until then, a reference to a shape in another file is a type error

## Mapper and tooling

- [x] `initialize`, `openProject`, `transform`, `closeProject`
- [x] UTF-8 and UTF-16 position encodings
- [x] Turtle syntax errors as diagnostics at the offending token
- [x] A count that is not one as a diagnostic at its value, and as a `SchemaError` when the loader imports the file. A value with no token of its own, such as a list, is reported at its property shape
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
- [x] Eager snapshots with shared objects and per-call failure caching
- [x] `safeFrom()` and `safeAll()` return mapping errors as data
- [x] JSON that ends at a cycle and names a named node instead of writing its shape inside itself
- [ ] An editor extension that hands `.ttl` files to the TypeScript language server

See [plan.md](plan.md) for the mapping features planned next.
