import { productionDeps } from "../_shared/deps.ts";
import { handleSetMode } from "./handler.ts";

const deps = productionDeps();
Deno.serve((req) => handleSetMode(req, deps));
