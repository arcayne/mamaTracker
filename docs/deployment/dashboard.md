# Publishing the dashboard

This is done by hand, once, by the owner, after the backend is deployed (`docs/deployment/backend.md`). It takes about 20 minutes. Run every command from the `dashboard/` folder.

The page itself holds no secret. Anyone who finds its address sees only the sign-in form, and the database refuses every read without an admin's session.

## 1. What you need

- The backend deployed and checked, with the two admin accounts created.
- For the Apps tab: the backend's curation update applied first (`docs/deployment/backend.md`, section 11). Published against a backend without it, the page still works: the Apps tab says that curation cannot be shown, and the alerts log loads without app names.
- Node 22 or newer.
- A Cloudflare account. The free plan is enough. Create it at https://dash.cloudflare.com/sign-up and switch on two-step sign-in.

## 2. Give the build its two settings

Create the file `dashboard/.env.production.local` with two lines:

```
VITE_SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR-PUBLISHABLE-KEY
```

The key is the **publishable** key from Project Settings > API keys (it starts with `sb_publishable_`; on an older project it is the key named `anon`). Both values are public and end up inside the page.

**Never put the secret key (`sb_secret_…` or `service_role`) in this file.** It would be published with the page and would give anyone full access to the database.

The file is ignored by git.

If a file `dashboard/.env.local` exists from development, delete it now. The build reads it as well, and a setting missing from the file above would silently be taken from it.

## 3. Build

```bash
npm ci
```

```bash
npm test
```

Expected: every test passes.

```bash
npm run build
```

Then make sure no secret was built in:

```bash
test -d dist && { grep -rlE "sb_secret_[A-Za-z0-9]|service_role|SERVICE_ROLE" dist; [ $? -eq 1 ] && echo no-secret-in-bundle; }
```

Expected: `no-secret-in-bundle`. If a file is listed, do not publish. Correct `.env.production.local` and build again. No output at all means there is no `dist` folder: build first.

That search cannot see an older-style secret key, which is one long encoded string. So search for your real secret key as well. This reads it from the `.env.admin` file of the backend guide and does not print it:

```bash
(set -a; . ../.env.admin; set +a; test -n "$SUPABASE_SERVICE_ROLE_KEY" && test -d dist && { grep -rlF "$SUPABASE_SERVICE_ROLE_KEY" dist; [ $? -eq 1 ] && echo no-secret-in-bundle; })
```

Expected: `no-secret-in-bundle`. A listed file means the secret key is in the page: do not publish. No output at all means the check could not run (no `dist` folder, or `.env.admin` missing or without the key) and proved nothing.

## 4. Publish

The three commands below use Cloudflare's tool `wrangler`. They were not run when this guide was written, so its questions and wording may differ a little from what is described.

```bash
npx wrangler login
```

A browser window opens. Allow access.

```bash
npx wrangler pages project create YOUR-PROJECT-NAME --production-branch main
```

```bash
npx wrangler pages deploy dist --project-name YOUR-PROJECT-NAME --branch main
```

The address this prints may be the address of this one upload, with a random part in front. The lasting address is in the Cloudflare dashboard under Workers & Pages > YOUR-PROJECT-NAME, of the form `https://YOUR-PROJECT-NAME.pages.dev`, possibly with a few extra characters if that name was taken. Note the lasting one: it is the address both admins use, and it replaces `YOUR-ADDRESS` below.

## 5. Check

1. Open the address on a laptop and on a phone. The sign-in form appears.
2. Sign in with an admin account. Home appears. Until the device has been created (section 8 of the backend guide ends with none) it says "No device has been created yet" and shows no controls. That is expected.
3. No "Alerts are not being checked" warning is shown. If it is, the watchdog is not running: go back to section 7 of the backend guide.
4. Later, once the device exists and her phone is set up: press **Start live tracking**. The countdown appears with "Waiting for phone". Press **Stop**. Be aware that Start really switches her phone to one position a minute until you stop it or 30 minutes pass.
   - If it says "The mode could not be changed", open section 6 of the backend guide: the `set-mode` check there covers this case.
5. Check the security headers:

```bash
curl -sI https://YOUR-ADDRESS | grep -i "content-security-policy"
```

Expected: one line that starts with `content-security-policy: default-src 'self'`.

6. If the map stays grey or the sign-in does nothing, open the browser's console (F12). A line that mentions "Content Security Policy" names what was blocked. The policy is in `dashboard/public/_headers`; a project whose address does not end in `.supabase.co` needs that address added after `connect-src`.

## 6. Tell Supabase the address

In the Supabase dashboard, under Authentication > URL Configuration, set **Site URL** to the address of the page. Supabase uses it only in the emails it sends, for example a password reset.

## 7. Afterwards

- **Publishing a change:** run sections 3 and 4 again, without `login` and `project create`.
- **Changing a password or locking an account:** Supabase dashboard > Authentication > Users.
- **Taking the page down:** Cloudflare dashboard > Workers & Pages > YOUR-PROJECT-NAME > Settings > Delete project. The data stays in Supabase.
- **Both admins use the same address.** Add it to the home screen of each phone.
