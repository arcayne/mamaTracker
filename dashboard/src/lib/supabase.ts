import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** False when the page was built without its two settings. The app then says so. */
export const configured = Boolean(url && key);

/** The one client of the running app. The session is kept in this browser until sign-out. */
export const supabase = createClient(url || "http://localhost", key || "missing");
