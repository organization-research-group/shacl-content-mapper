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
const entryPoint = {
  regex: "(^|/)(server|loader|register|runtime)\\.ts$",
  message: "An entry point is for consumers. Import the module that it gets this from.",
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
  restrict(["server.ts", "loader.ts", "register.ts"], parser),
  restrict(["runtime.ts"], parser, compiler),
  restrict(["runtime/**", ...shared], parser, compiler, entryPoint),
  restrict(["compile/**"], entryPoint),
);
