# Guiding principle

**Every successful mapping returns a fully materialized object that satisfies its generated
TypeScript type.** Check each mapped property, including nested objects and list members,
before returning the root. A bad publisher fails the book even if the caller only reads its title.

The mapper establishes the identity and structure of the objects it returns. It checks class
membership, cardinality, node kinds and the constraints needed to construct their TypeScript
representations. A separate validator establishes conformance to the complete shapes graph.

`from`, `all`, `safeFrom` and `safeAll` make the same checks. They differ in which roots they
map and how they report failures. Follow SHACL semantics wherever possible and document
differences in [coverage](docs/coverage.md). Mapping success makes no claim about SHACL
conformance. Leave whole-graph validation and SHACL-SPARQL to a separate validator.

## Architecture

Start with `src/ir.ts`. Its JSON model records the decisions that generated types and
runtime values must agree on. Both import paths use `compile/transform.ts`, and the rest of
the compiler is beside it in `compile/`.

- **Type checking.** TypeScript starts `server.ts`. The transform parses Turtle with source
  positions in `turtle.ts`. `declarations.ts` reads what the graph declares,
  `shacl.ts` decides what that means for the model and `emit.ts` writes a virtual TypeScript
  module with mappings back to the Turtle source.
- **Execution.** `register.ts` installs `compile/loader.ts`. The loader uses the same model
  builders. The resulting JavaScript module embeds the model and calls `instantiate`
  from `runtime.ts`, the public API. Find the four methods in `runtime/shape.ts`, object
  construction in `runtime/mapping.ts` and union selection in `runtime/unions.ts`.

Only `compile/` imports `n3`. Keep the runtime and shared modules independent of
`compile/`. Within `src/`, import implementation modules directly by relative
path. ESLint checks static imports, including imports of entry points and package
self-imports. Keep the same boundaries for dynamic imports.

The [README](README.md#layout) has the whole tree and an order to read it in.

When a mapping rule changes, trace it from the model through both paths. Test the inferred
type and the returned value or `ShapeError`. The consumers in `test/acceptance/` exercise
both paths through the built package.

Keep file errors separate from data errors. Invalid Turtle and unusable count declarations
produce compiler diagnostics and fail at import. A mapped value that fails its shape
produces a `ShapeError`. When changing N3.js or `compile/turtle.ts`, check source spans
as well as generated text. The token order matters for quoted list members and multiline
literals. See `test/turtle.test.ts` and `test/emit.test.ts`.

## Express invariants in types

Check untrusted Turtle, RDF terms and protocol messages at their boundaries. Once a fact is
known, carry it in the type so callers can rely on it. For example, the failure branch of
`Result<T>` contains a nonempty tuple of errors, so `errors[0]` always exists.

Prefer discriminated unions and exhaustive switches to optional fields and defensive
fallbacks. Avoid casts and non-null assertions that hide a missing check.

## Commits and documentation

Keep commits atomic. Each should make one change a reviewer can understand and revert on
its own. Include its tests and any documentation it makes necessary. Group small related
edits together. Separate file moves, refactors and behavior changes.

Before each commit, run these commands from the repository root and fix any failures.

```sh
npm run lint
git ls-files -z | xargs -0 node_modules/.bin/prettier --check --ignore-unknown
node_modules/.bin/tsc
npm test
npm run typecheck
```

`npm test` builds the mapper and runs the suite. `npm run typecheck` checks the example
against that build. The direct `tsc` command checks the mapper source and unit tests.

Use a short imperative commit subject such as `Count distinct terms in RDF lists`. Add a body
when the reason or a tradeoff needs explanation. Keep documentation equally concise. Name
the behavior and give a concrete example when useful. Skip stock AI phrasing, generic praise,
PR summaries and narration of the work.
