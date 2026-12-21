// Go-to-definition and hover, checked against TypeScript's language server
// (`tsc --lsp --stdio`). The server only runs a mapper when
//
//   - `initialize` carries `initializationOptions: { runExternalCode: true }`
//     (editors set this from workspace trust), and
//   - the mapper package is inside an open workspace folder.
//
// It runs the built mapper, so `npm run build` comes first.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repo, tsc } from "./helpers.ts";
import { rpcClient } from "./rpc.ts";

const mainPath = `${repo}example/main.ts`;

interface Position {
  line: number;
  character: number;
}
interface LocationLink {
  targetUri: string;
  targetSelectionRange: { start: Position; end: Position };
}

test("go-to-definition and hover resolve into the shapes file", async (t) => {
  assert.ok(existsSync(`${repo}dist/server.js`), "run `npm run build` first");

  const server = spawn(tsc, ["--lsp", "--stdio"], { cwd: repo, stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => void server.kill());

  // Requests from the server ask for configuration, or register a capability.
  const { request, notify } = rpcClient(server, (method, params) =>
    method === "workspace/configuration" ? params.items.map(() => null) : null,
  );

  // --- session --------------------------------------------------------------
  const main = readFileSync(mainPath, "utf8");
  const mainUri = pathToFileURL(mainPath).href;

  await request("initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(repo).href,
    workspaceFolders: [{ uri: pathToFileURL(repo).href, name: "repo" }],
    capabilities: {
      workspace: { configuration: true },
      textDocument: { definition: { linkSupport: true } },
    },
    initializationOptions: { runExternalCode: true },
  });
  notify("initialized", {});
  notify("textDocument/didOpen", {
    textDocument: { uri: mainUri, languageId: "typescript", version: 1, text: main },
  });

  /** Position of `word` inside the first occurrence of `snippet` in main.ts. */
  const positionOf = (snippet: string, word: string): Position => {
    const offset = main.indexOf(snippet) + snippet.indexOf(word);
    assert.ok(
      main.includes(snippet) && snippet.includes(word),
      `main.ts no longer contains ${snippet}`,
    );
    const before = main.slice(0, offset);
    return {
      line: before.split("\n").length - 1,
      character: offset - before.lastIndexOf("\n") - 1,
    };
  };

  /**
   * Where go-to-definition lands for a spot in main.ts, as
   * "<file>: <subject of the enclosing Turtle statement> -> <selected text>".
   */
  const definitionOf = async (snippet: string, word: string): Promise<string> => {
    const response = await request("textDocument/definition", {
      textDocument: { uri: mainUri },
      position: positionOf(snippet, word),
    });
    const [link] = response.result as LocationLink[];
    assert.ok(link, `no definition for ${word} in ${snippet}`);
    const targetPath = fileURLToPath(link.targetUri);
    const lines = readFileSync(targetPath, "utf8").split("\n");
    const { start, end } = link.targetSelectionRange;
    assert.equal(start.line, end.line);
    // Statements in the fixtures start in column 0; walk up to the nearest one.
    let subjectLine = start.line;
    while (subjectLine > 0 && !/^[^\s#]/.test(lines[subjectLine]!)) subjectLine--;
    const subject = lines[subjectLine]!.trim().split(/\s/)[0];
    return `${basename(targetPath)}: ${subject} -> ${lines[start.line]!.slice(start.character, end.character)}`;
  };

  // A shape name goes to the shape's own subject.
  assert.equal(
    await definitionOf("RecordShape.safeAll(store)", "RecordShape"),
    "music.shapes.ttl: :RecordShape -> :RecordShape",
  );
  // A property goes to the object of sh:path in its property shape, wherever
  // that shape is declared.
  assert.equal(
    await definitionOf("track.title", "title"),
    "music.shapes.ttl: :Title -> dcterms:title",
  );
  assert.equal(await definitionOf("artist.name", "name"), "music.shapes.ttl: :Name -> foaf:name");
  assert.equal(
    await definitionOf("track.songwriters", "songwriters"),
    "music.shapes.ttl: :TrackShape -> dcterms:creator",
  );

  const hover = await request("textDocument/hover", {
    textDocument: { uri: mainUri },
    position: positionOf("track.title", "title"),
  });
  assert.match(JSON.stringify(hover.result.contents), /TrackShape\.title: string/);

  await request("shutdown", null);
  notify("exit", null);
});
