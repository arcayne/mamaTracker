import { productionDeps } from "../_shared/deps.ts";
import { handleWatchdog } from "./handler.ts";

const deps = productionDeps();
Deno.serve((req) => handleWatchdog(req, deps));
