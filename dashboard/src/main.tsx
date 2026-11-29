import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { createApi } from "./lib/api";
import { configured, supabase } from "./lib/supabase";

const api = createApi(supabase);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App api={api} configured={configured} />
  </StrictMode>,
);
