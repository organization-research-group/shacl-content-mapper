// node --import shacl-content-mapper/register app.js

import { register } from "node:module";

register(import.meta.url.endsWith(".ts") ? "./loader.ts" : "./loader.js", import.meta.url);
