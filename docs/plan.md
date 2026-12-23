# Roadmap

See [coverage](coverage.md) for current support and limitations.

## Files and configuration

- Follow `owl:imports` during type checking and at runtime. Report imported
  files to TypeScript through `watchedFiles` so edits trigger a rebuild.
- Make property naming configurable. The Node loader needs access to the
  same settings as the TypeScript mapper.

## Tooling

- Add a Vite plugin that loads `.shapes.ttl` imports.
- Add an editor extension that sends shapes files to the TypeScript
  language server for diagnostics and navigation.

## Open questions

- Should the mapper generate a field name for a complex path without
  `sh:name`? How would the name change if the path changes?
- How should `sh:and` combine shapes that assign different types to the same field?
- Which constraints on node shapes should affect the generated object type?
- How should `all()` and `safeAll()` handle `sh:targetNode`,
  `sh:targetSubjectsOf` and `sh:targetObjectsOf`, especially for literal targets?
