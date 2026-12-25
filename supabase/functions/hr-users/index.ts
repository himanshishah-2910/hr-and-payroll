// Creates and manages logins. Runs on Supabase, where the service key is already available, so no secret is in this repository.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SITES = /^https:\/\/hr-and-payroll(-[a-z0-9]+)*\.vercel\.app$/;
const ROLES = ["admin", "hr", "site", "checker", "approver"];
class Stop extends Error {}
const stop = (m: string): never => { throw new Stop(m); };
const run = async (fn: string, args: Record<string, unknown> = {}) => {
  const { data, error } = await db.rpc(fn, args);
  if (error) stop(/OWN_LOGIN/.test(error.message) ? "You cannot stop or change the role of your own login." : /NOT_ALLOWED/.test(error.message) ? "Only an Admin can do this." : "Could not save this login.");
  return data;
};
const password = (p: unknown) => typeof p === "string" && p.length >= 10 && p.length <= 72 ? p : stop("The password must have at least 10 characters.");
const email = (e: unknown) => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim()) && e.length < 200 ? e.trim().toLowerCase() : stop("Enter a valid email.");
const name = (n: unknown) => typeof n === "string" && n.trim() && n.length <= 80 ? n.trim() : stop("Enter a name.");
const make = async (e: string, p: string) => {
  const { data, error } = await db.auth.admin.createUser({ email: e, password: p, email_confirm: true });
  if (error || !data.user) stop(/already|exists/i.test(error?.message ?? "") ? "This email already has a login." : /password/i.test(error?.message ?? "") ? "Choose a stronger password." : "Could not create this login.");
  return data.user!.id;
};
async function handle(req: Request) {
  const b = await req.json();
  if (b.action === "setup_open") return { open: await run("hr_setup_open") };
  if (b.action === "setup") {
    const e = email(b.email), n = name(b.name), p = password(b.password);
    const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(b.code ?? "").trim().toUpperCase())))].map((x) => x.toString(16).padStart(2, "0")).join("");
    if (!(await run("hr_setup_check", { p_email: e, p_hash: h }))) stop("The email or setup code is not correct.");
    const id = await make(e, p);
    try { await run("hr_user_save", { p_actor: id, p_id: id, p_name: n, p_email: e, p_role: "admin", p_site: null, p_active: true }); } catch (x) { await db.auth.admin.deleteUser(id); throw x; }
    return { ok: true };
  }
  const { data } = await db.auth.getUser((req.headers.get("authorization") ?? "").replace(/^Bearer /i, ""));
  const me = data?.user?.id ?? stop("Sign in again.");
  const list = await run("hr_user_list", { p_actor: me });
  if (b.action === "list") return { users: list };
  if (b.action === "password") {
    if (!list.some((u: { id: string }) => u.id === b.id)) stop("This login was not found.");
    const { error } = await db.auth.admin.updateUserById(b.id, { password: password(b.password) });
    if (error) stop("Could not change the password. Try a stronger one.");
    return { ok: true };
  }
  if (b.action === "save") {
    const role = ROLES.includes(b.role) ? b.role : stop("Choose a role."), site = role === "site" ? (String(b.site ?? "").trim() || stop("Choose a site.")) : null;
    if (b.id) {
      const u = list.find((u: { id: string }) => u.id === b.id) ?? stop("This login was not found.");
      await run("hr_user_save", { p_actor: me, p_id: u.id, p_name: name(b.name), p_email: u.email, p_role: role, p_site: site, p_active: b.active !== false });
    } else {
      const n = name(b.name), e = email(b.email), id = await make(e, password(b.password));
      try { await run("hr_user_save", { p_actor: me, p_id: id, p_name: n, p_email: e, p_role: role, p_site: site, p_active: true }); } catch (x) { await db.auth.admin.deleteUser(id); throw x; }
    }
    return { ok: true };
  }
  return stop("Unknown action.");
}
Deno.serve(async (req: Request) => {
  const o = req.headers.get("origin") ?? "", h: Record<string, string> = { "content-type": "application/json", vary: "origin", ...(SITES.test(o) ? { "access-control-allow-origin": o, "access-control-allow-headers": "authorization,apikey,content-type,x-client-info,x-supabase-api-version", "access-control-allow-methods": "POST" } : {}) };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  try { return new Response(JSON.stringify(await handle(req)), { headers: h }); }
  catch (e) { if (!(e instanceof Stop)) console.error(e); return new Response(JSON.stringify({ error: e instanceof Stop ? e.message : "Something went wrong. Try again." }), { headers: h }); }
});
