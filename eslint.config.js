import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

// What a module of the mapper may import. A pattern is matched against the
// specifier as written, so each covers `./x`, `../x` and anything deeper.
const parser = {
  regex: "^n3(/|$)",
  message: "Only compile/ reads Turtle. The runtime must work without the parser.",
};
const compiler = {
  regex: "(^|/)compile/",
  message: "The runtime and the modules it shares with the compiler must not depend on compile/.",
};
// With any extension or none: TypeScript resolves `./runtime.js` to runtime.ts.
// Nor does one entry point import another: runtime.ts would get the compiler with loader.ts.
const entryPoint = {
  regex: "^\\.{1,2}/(.*/)?(server|loader|register|runtime)(\\.[cm]?[jt]sx?)?$",
  message: "An entry point is for consumers. Import the module that it gets this from.",
};
// The package can import itself by name, which reaches the entry points by another way.
const self = {
  regex: "^shacl-content-mapper(/|$)",
  message: "The mapper imports its own modules by relative path, not through its package.",
};
const restrict = (files, ...patterns) => ({
  files: files.map((file) => `src/${file}`),
  rules: { "no-restricted-imports": ["error", { patterns }] },
});
const shared = ["ir.ts", "namespaces.ts", "protocol.ts"];

export default defineConfig(
  globalIgnores(["**/dist/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  { files: ["**/test/**"], rules: { "@typescript-eslint/no-explicit-any": "off" } },
  // The last entry that matches a file sets the rule, so each file is in one entry.
  restrict(["server.ts", "loader.ts", "register.ts"], parser, entryPoint, self),
  restrict(["runtime.ts", "runtime/**", ...shared], parser, compiler, entryPoint, self),
  restrict(["compile/**"], entryPoint, self),
);
