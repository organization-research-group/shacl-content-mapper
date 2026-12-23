// node --import shacl-content-mapper/register app.js

import { registerHooks } from "node:module";
import { load } from "./compile/loader.ts";

registerHooks({ load });
