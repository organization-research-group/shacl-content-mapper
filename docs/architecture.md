# How the mapper loads a shapes file

TypeScript and Node each compile the same Turtle file. Both start in
[`transform.ts`](../src/compile/transform.ts) and build the same
[model](../src/ir.ts). TypeScript needs declarations for the import.
Node needs JavaScript that creates the shape objects.

## From Turtle to a field

Consider the track number in [the music example](../example/music.shapes.ttl).

```turtle
sh:property [
    sh:path mo:track_number ;
    sh:name "number" ;
    sh:datatype xsd:integer ;
    sh:minCount 1 ;
    sh:maxCount 1
]
```

1. [`turtle.ts`](../src/compile/turtle.ts) parses the file with N3.js.
   Token callbacks and a data factory associate triples with source ranges.
   For this field, go-to-definition points to `mo:track_number`.
2. [`declarations.ts`](../src/compile/declarations.ts) reads the path,
   proposed name and counts. [`names.ts`](../src/compile/names.ts) resolves
   naming conflicts within each shape.
3. [`shacl.ts`](../src/compile/shacl.ts) records the field name `number`,
   cardinality `one` and literal representation `integer`. The model keeps
   the full datatype IRI so the runtime can distinguish `xsd:integer`
   from other datatypes that also map to JavaScript numbers.

### Type checking

TypeScript starts [`server.ts`](../src/server.ts). For each transform request,
[`emit.ts`](../src/compile/emit.ts) generates a virtual TypeScript module.
The track interface contains `readonly number: number`.
[`fragment.ts`](../src/compile/fragment.ts) maps generated identifiers back
to Turtle tokens for diagnostics and navigation.

### Execution

[`register.ts`](../src/register.ts) installs the [Node loader](../src/compile/loader.ts).
The loader embeds the model in an ES module that calls
[`instantiate`](../src/runtime/shape.ts). Only the compiler imports N3.js.
The runtime works with an RDF/JS dataset.

When a caller maps a track, [`mapping.ts`](../src/runtime/mapping.ts)
follows `mo:track_number`, requires exactly one value and checks its datatype.
[`literals.ts`](../src/runtime/literals.ts) converts the text to a number.
If the number is missing or invalid, as in `"1.5"^^xsd:integer`, the
mapper rejects the track and any record that includes it.

## Shared objects and errors

Each mapping call has its own cache keyed by shape and RDF term.
The mapper caches an object before queuing its properties. A reference back
to that node can then reuse the object, even in a cycle.

Once the queue is empty, the mapper propagates failures from each invalid
object to its dependents. If two records share a songwriter with a missing
name, the mapper checks the songwriter once. Both records fail, each with
its own path to the missing name.

For each root, a breadth-first traversal reports nearby errors first and
uses the first path to each failing object. `safeFrom()` and `safeAll()`
return all these errors without a limit. `from()` and `all()` throw the
first one. Unexpected exceptions propagate through all four methods.

## File diagnostics

| Problem                             | Type checking   | Node import          |
| ----------------------------------- | --------------- | -------------------- |
| Turtle syntax error                 | `shacl1`        | Throws `SyntaxError` |
| Invalid count or direct union cycle | `shacl2`        | Throws `SchemaError` |
| Undefined shape                     | Unresolved name | Succeeds             |

A mapper diagnostic suppresses other type errors in the project. An
unresolved name appears alongside other TypeScript errors. At runtime,
a direct reference to an undefined shape fails for any supplied value.
An undefined member in a union never matches.

Source ranges use UTF-16 offsets internally. The server converts them to
UTF-8 byte offsets if necessary. A lexer error may identify only a line.
When a count lacks a source token, the diagnostic points to the property
shape if possible. Labeled blank nodes lack a source range, so they sort
last and the diagnostic may fall back to the start of the file.

## Editor support

Hover and go-to-definition use the source ranges in the generated module.
Several generated fields can point to the same shared property in Turtle.

The TypeScript language server needs `initializationOptions: { runExternalCode: true }`
and the mapper package inside an open workspace folder. For a local
installation, include the mapper checkout in the workspace.

To see diagnostics while editing the shapes, configure the editor to send
`.shapes.ttl` files to the TypeScript language server. For a VS Code example,
see `dhtml-vscode` in the [sample mapper](https://github.com/DanielRosenwasser/content-mapper-sample).

## Protocol

The repository installs the protocol schema at
`node_modules/@typescript/native/schemas/contentmapper.schema.json`.
[`protocol.ts`](../src/protocol.ts) describes the subset used here.
See also the [TypeScript implementation guide](https://www.typescriptlang.org/docs/handbook/content-mappers/implementation.html).

The server handles JSON-RPC over stdio with `Content-Length` framing.
It reports unknown methods with `-32601`, invalid parameters (including
unsupported position encodings) with `-32602` and internal errors with
`-32603`. It accepts subsequent requests after these errors. Malformed
JSON or a missing `Content-Length` can terminate the process.

## Testing a change

Run `npm test` to build the mapper and run the suite. `npm run typecheck`
checks the music example against that build. Use `npm run lint` for ESLint
and `npm run format` to rewrite files with Prettier.

In this repository, `@typescript/native` provides the TypeScript 7 `tsc`
executable. The `typescript` dependency points to TypeScript 6 for
`typescript-eslint`. If an incremental build reuses an older transform
after a local change, run `tsc --build --force --runExternalCode` in
the consumer project.

For a mapping rule, check the model, generated type and runtime result.
The [acceptance tests](../test/acceptance.test.ts) type-check and run the
same consumers through the built package. For example,
[`orders.ts`](../test/acceptance/orders.ts) assigns the first list item to
a `string` with `noUncheckedIndexedAccess` enabled, then verifies that an
empty list fails to map.

For parser changes, check [token ranges](../test/turtle.test.ts) and
[generated spans](../test/emit.test.ts). A quoted list member and the next
member can produce two triples during a single token callback.
[`editor.test.ts`](../test/editor.test.ts) exercises hover and
go-to-definition through the TypeScript language server.
