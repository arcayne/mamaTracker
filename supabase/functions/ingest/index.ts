import { productionDeps } from "../_shared/deps.ts";
import { handleIngest } from "./handler.ts";

const deps = productionDeps();
Deno.serve((req) => handleIngest(req, deps));
