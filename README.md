# Moneta

Moneta is an automated Watsapp outreach and web analytics platform for Value Digital hive (VDH) and their beneficiaries that transforms unstructured Watsapp community engagement into a tracked longitudinal learner journey to reduce the friction associated with tracking and requiste support.

This repository also holds the VDH warm-up exercise: **Moneta To-Do**, a to-do list web app with user accounts.

- **Live app:** https://moneta-to-do-xkx0ju.freebuff.site
- **Test account:** `demo@moneta.app` / `MonetaDemo2026`

The test account already has lists with open and done items. You can also create your own account in a few seconds.

## What was built

- **Accounts:** sign up with email and password, log in, log out. Sessions last 30 days and survive page refreshes. Signed-out visitors see the login screen and cannot reach any list data.
- **Lists:** create, rename, and delete a list. Delete asks for confirmation. Each list shows how many items are open.
- **Items:** add, edit, tick done, untick, and delete an item. Done items are struck through. Filter by All / Open / Done, or clear completed items.
- **Due dates:** each item can have an optional due date. Overdue items (open items with a past due date) get a red highlight and an "Overdue" label. The list header shows an overdue count.
- **Reorder items:** drag and drop items with a mouse or trackpad. You can also use the up/down buttons on each item, or the keyboard: focus an item and press `Alt+↑` / `Alt+↓`. The order is saved on the server. Reordering is available in the All view.
- **Share a list:** the owner can share a list with another registered user by email. The shared user sees the list with a "Shared" tag and can add, edit, tick, reorder, and delete items. Only the owner can rename or delete the list or manage sharing. Access can be removed at any time.
- **Password reset:** "Forgot password?" sends a one-time reset link that expires in 30 minutes. Using it signs out old sessions and lets the user choose a new password.
- **Themes:** Light, Dark, and Custom mode. Custom lets the user pick an accent colour and a background colour. The choice is saved in the browser.
- **Accessibility:** full keyboard use, visible focus outlines, a skip link, screen-reader labels on buttons and inputs, labelled dialogs with a focus trap and focus return, live regions for toasts and errors, and reduced-motion support.
- **Private data:** every list belongs to one account. All API queries are scoped to the signed-in user or to lists shared with them. Another user cannot read or change your data, even by editing URLs or API requests.
- **Responsive:** works on phone screens and desktop browsers.

## Stack and hosting

- **Front end:** plain HTML, CSS and JavaScript (no framework, no build step).
- **Back end:** a Cloudflare Worker (`src/worker.js`) that serves the static pages and a small JSON API.
- **Database:** Cloudflare D1 (SQLite), with tables for users, sessions, lists, items, list shares and password resets. The Worker creates and upgrades the tables on first run; `schema.sql` mirrors them.
- **Hosting:** Cloudflare Workers via Freebuff Sites, served over HTTPS.
- **Security:** passwords are hashed with PBKDF2-SHA256 (100,000 iterations, random salt per user) and never stored in plain text. Sessions use random tokens stored as SHA-256 hashes in the database and sent in an `HttpOnly`, `SameSite=Lax`, `Secure` cookie. State-changing requests from other origins are rejected. Reset tokens are stored as hashes, expire after 30 minutes and work once. No secrets are stored in the repository.
- **CI:** GitHub Actions workflow in `.github/workflows/ci.yml` runs a syntax check, starts a local Worker and runs the smoke test on every push and pull request.

## Run it locally

Requirements: Node.js 20 or newer.

```bash
npm install
npm run dev
```

Open http://127.0.0.1:8787. The local database is created automatically in `.wrangler/` on the first request. Data is local to your machine.

To run the end-to-end check against the local server (or any deployed URL):

```bash
npm run smoke -- http://127.0.0.1:8787
npm run smoke -- https://moneta-to-do-xkx0ju.freebuff.site
```

The smoke test has 97 checks. It covers sign-up, login, logout, session handling, list and item actions, due dates, reordering, sharing, password reset, access control between users, and cross-origin request blocking.

## Password reset email

The reset flow works without any setup: when no email provider is configured, the API returns the one-time reset link and the page shows an "Open your reset link" button instead of sending an email. This makes the flow usable and testable in this demo.

To send real emails, add a [Resend](https://resend.com) API key as a Worker secret:

- `RESEND_API_KEY`: your Resend API key.
- `EMAIL_FROM` (optional): the sender address, for example `Moneta To-Do <todo@yourdomain.com>`. Without it, Resend's test sender `onboarding@resend.dev` is used.
- `SHOW_RESET_LINK=0` (optional): hide the on-screen link when email delivery works, so the link is sent only by email.

In Freebuff Sites, add secrets in the Sites panel. For local development, put them in a `.dev.vars` file (already ignored by git).

## API overview

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/signup` | Create an account and start a session |
| POST | `/api/auth/login` | Log in |
| POST | `/api/auth/logout` | End the session |
| GET | `/api/auth/me` | Current user |
| POST | `/api/auth/forgot` | Request a password reset link |
| POST | `/api/auth/reset` | Set a new password with a reset token |
| GET | `/api/lists` | All lists the user owns or shares, with items, due dates and open counts |
| POST | `/api/lists` | Create a list |
| PATCH | `/api/lists/:id` | Rename a list (owner only) |
| DELETE | `/api/lists/:id` | Delete a list and its items (owner only) |
| POST | `/api/lists/:id/items` | Add an item (optional `dueDate`: `YYYY-MM-DD`) |
| PATCH | `/api/items/:id` | Edit an item's text, done state or due date |
| DELETE | `/api/items/:id` | Delete an item |
| POST | `/api/lists/:id/reorder` | Save a new item order (`{ itemIds: [...] }`) |
| GET | `/api/lists/:id/shares` | List who has access (owner only) |
| POST | `/api/lists/:id/shares` | Share a list with a user by email (owner only) |
| DELETE | `/api/lists/:id/shares/:userId` | Remove a user's access (owner only) |

All list and item routes return `401` when no valid session exists. They return `404` when the list belongs to another user, and `403` when a shared user tries an owner-only action.

## Project layout

```
public/                 Static front end (index.html, styles.css, app.js)
src/worker.js           Worker: API, auth, sessions, sharing, reset, access checks
schema.sql              Database schema (for reference)
wrangler.toml           Local development config
freebuff-site.json      Deploy manifest for Freebuff Sites
scripts/smoke-test.mjs  End-to-end smoke test (97 checks)
.github/workflows/ci.yml  CI: syntax check + smoke test on every push
```

## Checks done

- Local smoke test against `wrangler dev`: 97 passed.
- Preview deploy smoke test: 97 passed.
- Production deploy smoke test: 97 passed.
- Browser checks on the preview site: themes, due dates and overdue highlight, reorder by button, keyboard and drag and drop (order survives reload), filter hint, edit due date, tick done removes overdue, modal focus trap and Escape, skip link, no horizontal overflow at 390 px, forgot/reset password, sharing and removing access with two accounts.

## Known issues and limits

- The demo deployment has no email provider set up, so password reset shows the one-time link on screen. Add `RESEND_API_KEY` to send real email. While the link is shown on screen, anyone who knows an account's email can request a reset for it; do not use this demo setup with real data.
- Drag and drop uses the browser's mouse drag events. It does not work on most touch screens; use the up/down buttons instead (these also work with the keyboard). `Alt+↑` / `Alt+↓` works when an item or its controls have focus in the All view.
- Reordering is disabled when a filter (Open or Done) is active, because the hidden items keep their positions.
- The login, sign-up and reset rate limiter is in-memory per Worker instance, so it is best effort only.
- The app is a single page. Browser back/forward does not switch lists, and a refresh reopens the last list used on that device.
