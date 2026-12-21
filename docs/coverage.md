# Coverage

A box is ticked when both halves exist: the generated type and the check
made when a property is read. Partial support is unticked, with a note.
Section numbers refer to the [SHACL specification](https://www.w3.org/TR/shacl/).

## SHACL Core

### Shapes and targets (§2)

- [x] Node shapes declared with `rdf:type sh:NodeShape`
- [x] Node shapes that are only referenced (`sh:node`, members of `sh:or`)
- [ ] Node shapes with neither a type nor a reference
- [x] `sh:targetClass`, several per shape. Used by `all()` and to tell union members apart
- [x] Implicit class targets (a shape that is also an `rdfs:Class`)
- [ ] `sh:targetNode`, `sh:targetSubjectsOf`, `sh:targetObjectsOf`
- [x] `sh:deactivated` on property shapes
- [ ] `sh:deactivated` on node shapes
- [ ] `sh:severity`, `sh:message`
- [ ] Constraints directly on a node shape (`sh:datatype`, `sh:or`, `sh:in`, … without `sh:property`). Ignored silently

### Property shapes and paths (§2.3)

- [x] `sh:property` with named (shared) and inline property shapes
- [ ] `sh:property` inside a property shape. Partial: only to describe list members
- [x] Predicate paths
- [x] Inverse paths
- [x] Sequence paths
- [x] Alternative paths
- [x] `sh:zeroOrMorePath`, `sh:oneOrMorePath`, `sh:zeroOrOnePath`
- [x] RDF lists as ordered arrays
- [ ] `sh:minCount`, `sh:maxCount` on the members of a list

A list is recognised by a nested property shape whose path is
`( [ sh:zeroOrMorePath rdf:rest ] rdf:first )`, which types the members, or
by `sh:node dash:ListShape`. It is read cell by cell, so order and
duplicates are kept.

A path yields each reachable node once. A path that is not a single
predicate has no obvious name, so its property shape needs `sh:name`;
without one it is left out, and the interface gets a `// Skipped:` comment.

### Names and documentation

- [x] `sh:name` as the property name, else the path's local name
- [x] Name collisions within a shape (both fall back to the path's local name)
- [x] `rdfs:label` of a node shape in its doc comment
- [ ] `sh:description` in the property's doc comment
- [ ] Language-tagged `sh:name` (the first literal is used)
- [ ] `sh:order`, `sh:group`, `sh:defaultValue`

### Value type (§4.1)

- [x] `sh:datatype` with `xsd:string`, `xsd:anyURI`, `xsd:boolean`, the common numeric types, `xsd:dateTime`
- [x] `sh:datatype rdf:langString`
- [x] Any other `sh:datatype`, as an RDF/JS `Literal`. The lexical form is not checked
- [ ] `xsd:date`, `xsd:time`, `xsd:gYear`, durations as something better than a `Literal`
- [ ] Integers beyond `Number.MAX_SAFE_INTEGER`
- [ ] `sh:class`. Partial: typed as the one shape that targets the class, else as an IRI. `rdf:type` is not checked, subclasses are not considered, and a blank node is rejected when no shape targets the class
- [ ] `sh:nodeKind`. Partial: only `sh:IRI`; the other kinds become `Term`, unchecked

### Cardinality (§4.2)

- [x] `sh:minCount`
- [x] `sh:maxCount`

### Value range (§4.3)

- [ ] `sh:minInclusive`, `sh:minExclusive`, `sh:maxInclusive`, `sh:maxExclusive`

### String-based (§4.4)

- [ ] `sh:minLength`, `sh:maxLength`
- [ ] `sh:pattern`, `sh:flags`
- [ ] `sh:languageIn`
- [ ] `sh:uniqueLang`

### Property pair (§4.5)

- [ ] `sh:equals`, `sh:disjoint`, `sh:lessThan`, `sh:lessThanOrEquals`

### Logical (§4.6)

- [x] `sh:or` of shapes, datatypes, or both
- [ ] `sh:xone`. Partial: a union like `sh:or`; "exactly one" is not enforced
- [ ] Union members without a target class. Partial: such a member accepts any node, so it shadows the members after it
- [ ] `sh:and`
- [ ] `sh:not`

### Shape-based (§4.7)

- [x] `sh:node` to a named shape, including recursion
- [x] `sh:node` to a blank-node shape, as an inline object type
- [ ] A blank-node shape that refers to itself. Partial: the inner reference becomes `Term`
- [ ] `sh:qualifiedValueShape`, `sh:qualifiedMinCount`, `sh:qualifiedMaxCount`

### Other (§4.8)

- [x] `sh:in` with literals and IRIs
- [ ] `sh:hasValue`
- [ ] `sh:closed`, `sh:ignoredProperties`

An unsupported `sh:` predicate on a property shape is named in the
property's doc comment.

## Beyond SHACL Core

- [ ] SHACL-SPARQL (`sh:sparql`, custom constraint components)
- [ ] Running a SHACL engine for what types cannot express
- [ ] Shapes split over several files (`owl:imports`)

## Mapper and tooling

- [x] `initialize`, `openProject`, `transform`, `closeProject`
- [x] UTF-8 and UTF-16 position encodings
- [x] Turtle syntax errors as diagnostics at the offending token
- [x] Span mappings for shape and property names
- [x] Go-to-definition and hover, tested against `tsc --lsp`
- [x] Node loader (`--import shacl-content-mapper/register`)
- [ ] Rename (excluded on purpose)
- [ ] Navigation into properties of inline shapes (mapped, untested)
- [ ] Mapper options from `tsconfig.json`
- [ ] `dynamicConfig` and `watchedFiles`
- [ ] A bundler plugin
- [ ] Caching of property reads
- [ ] An editor extension that hands `.ttl` files to the TypeScript language server

## Next

1. Small additions: `sh:description`, `sh:hasValue`, the other `sh:nodeKind`
   values, and a node type (IRI or blank node) so `sh:class` accepts blank
   nodes.
2. `validate(dataset)`: hand the embedded shapes to a SHACL engine and
   return its report. This covers §4.3 to §4.5 without typing them.
3. Union discrimination: when no target class matches, check each member
   structurally. This is where the runtime is stricter than SHACL.
4. Shapes in several files: follow `owl:imports` and report the files as
   `watchedFiles`.
5. Options, starting with the naming strategy. The loader needs a way to
   read what the compiler passes to the mapper.
6. A Vite plugin, then an editor extension.
7. `sh:and`, `sh:not`, `sh:closed`, constraints on node shapes, the other
   target types.
