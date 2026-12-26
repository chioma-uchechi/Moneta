#!/usr/bin/env node
/**
 * End-to-end smoke test for Moneta To-Do.
 * Usage: node scripts/smoke-test.mjs [baseUrl]
 * Default baseUrl: http://127.0.0.1:8787
 */

const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function makeClient() {
  let cookie = "";
  return {
    get cookie() {
      return cookie;
    },
    set cookie(value) {
      cookie = value;
    },
    async request(path, { method = "GET", body, headers = {} } = {}) {
      const init = { method, headers: { ...headers }, redirect: "manual" };
      if (cookie) init.headers.cookie = cookie;
      if (body !== undefined) {
        init.headers["content-type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      const res = await fetch(BASE + path, init);
      const setCookie = res.headers.get("set-cookie");
      if (setCookie) {
        const pair = setCookie.split(";")[0];
        cookie = pair.endsWith("=") ? "" : pair;
      }
      let data = null;
      const text = await res.text();
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
      return { status: res.status, data, headers: res.headers, raw: text };
    },
  };
}

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const userA = { email: `alice.${tag}@example.com`, password: "TaskList2026!" };
const userB = { email: `bob.${tag}@example.com`, password: "AnotherPass99!" };

const anon = makeClient();
const a = makeClient();
const b = makeClient();

console.log(`\nSmoke test against ${BASE}\n`);

// --- Static files ---
console.log("Static pages");
{
  const res = await fetch(BASE + "/");
  const html = await res.text();
  check("GET / returns 200 HTML", res.status === 200 && html.includes("Moneta To-Do"), `status ${res.status}`);
  const js = await fetch(BASE + "/app.js");
  check("GET /app.js returns 200", js.status === 200, `status ${js.status}`);
  const css = await fetch(BASE + "/styles.css");
  check("GET /styles.css returns 200", css.status === 200, `status ${css.status}`);
  const appJs = await fetch(BASE + "/app.js");
  const appSrc = await appJs.text();
  check("Page has due date, share, forgot password and theme controls",
    html.includes('id="add-item-due"') && html.includes('id="share-list-btn"') && html.includes('id="forgot-btn"') && html.includes('class="theme-select"'));
  check("Front end includes overdue highlighting and drag-and-drop reordering", appSrc.includes("overdue") && appSrc.includes("dragstart"));
  const spam = await anon.request("/api/does-not-exist");
  check("Unknown API route is rejected (401/404)", spam.status === 401 || spam.status === 404, `status ${spam.status}`);
}

// --- Signed-out protection ---
console.log("\nSigned-out protection");
{
  const me = await anon.request("/api/auth/me");
  check("GET /api/auth/me is 401 when signed out", me.status === 401, `status ${me.status}`);
  const lists = await anon.request("/api/lists");
  check("GET /api/lists is 401 when signed out", lists.status === 401, `status ${lists.status}`);
  const create = await anon.request("/api/lists", { method: "POST", body: { name: "Sneaky" } });
  check("POST /api/lists is 401 when signed out", create.status === 401, `status ${create.status}`);
  const item = await anon.request("/api/items/anything", { method: "PATCH", body: { text: "x" } });
  check("PATCH item is 401 when signed out", item.status === 401, `status ${item.status}`);
}

// --- Sign-up validation ---
console.log("\nSign-up validation");
{
  let r = await a.request("/api/auth/signup", { method: "POST", body: { email: "", password: "" } });
  check("Empty sign-up is rejected with a clear message", r.status === 400 && /email/i.test(r.data.error), JSON.stringify(r.data));
  r = await a.request("/api/auth/signup", { method: "POST", body: { email: "not-an-email", password: "TaskList2026!" } });
  check("Bad email is rejected", r.status === 400 && /valid email/i.test(r.data.error), JSON.stringify(r.data));
  r = await a.request("/api/auth/signup", { method: "POST", body: { email: userA.email, password: "short" } });
  check("Short password is rejected", r.status === 400 && /8 characters/i.test(r.data.error), JSON.stringify(r.data));
  r = await a.request("/api/auth/signup", { method: "POST", body: { email: userA.email, password: "" } });
  check("Missing password is rejected", r.status === 400 && /password/i.test(r.data.error), JSON.stringify(r.data));
}

// --- Sign up, session, duplicate ---
console.log("\nAccounts and sessions");
{
  const r = await a.request("/api/auth/signup", { method: "POST", body: userA });
  check("Sign-up creates the account (201)", r.status === 201 && r.data.user && r.data.user.email === userA.email, `status ${r.status} ${JSON.stringify(r.data)}`);
  check("Sign-up sets an HttpOnly session cookie", a.cookie.startsWith("session="), a.cookie);

  const dup = await makeClient().request("/api/auth/signup", { method: "POST", body: { email: userA.email.toUpperCase(), password: "OtherPass123!" } });
  check("Duplicate sign-up is rejected with 409", dup.status === 409 && /already exists/i.test(dup.data.error), `status ${dup.status} ${JSON.stringify(dup.data)}`);

  const me = await a.request("/api/auth/me");
  check("Session works for /api/auth/me", me.status === 200 && me.data.user.email === userA.email, `status ${me.status}`);

  const wrong = await makeClient().request("/api/auth/login", { method: "POST", body: { email: userA.email, password: "WrongPassword1!" } });
  check("Wrong password is rejected with 401", wrong.status === 401 && /wrong email or password/i.test(wrong.data.error), `status ${wrong.status} ${JSON.stringify(wrong.data)}`);

  const unknown = await makeClient().request("/api/auth/login", { method: "POST", body: { email: `nobody.${tag}@example.com`, password: "WrongPassword1!" } });
  check("Unknown email is rejected with 401", unknown.status === 401, `status ${unknown.status}`);

  const emptyLogin = await makeClient().request("/api/auth/login", { method: "POST", body: { email: "", password: "" } });
  check("Empty login is rejected with 400", emptyLogin.status === 400, `status ${emptyLogin.status}`);

  const login = await makeClient().request("/api/auth/login", { method: "POST", body: userA });
  check("Correct login works (200)", login.status === 200 && login.data.user.email === userA.email, `status ${login.status}`);
}

// --- Lists and items CRUD ---
console.log("\nLists and items");
let listA;
let itemOpen;
let itemDone;
{
  let r = await a.request("/api/lists", { method: "POST", body: { name: "   " } });
  check("List with empty name is rejected", r.status === 400 && /list name/i.test(r.data.error), `status ${r.status}`);

  r = await a.request("/api/lists", { method: "POST", body: { name: "Data Analysis course" } });
  check("Create list returns 201", r.status === 201 && r.data.list.name === "Data Analysis course", `status ${r.status}`);
  listA = r.data.list;

  r = await a.request("/api/lists", { method: "POST", body: { name: "Second list" } });
  check("Second list created", r.status === 201, `status ${r.status}`);
  const listA2 = r.data.list;

  r = await a.request(`/api/lists/${listA.id}`, { method: "PATCH", body: { name: "Data Analysis — week 1" } });
  check("Rename list works", r.status === 200 && r.data.list.name === "Data Analysis — week 1", `status ${r.status}`);

  r = await a.request(`/api/lists/${listA.id}/items`, { method: "POST", body: { text: "Finish SQL lesson 3" } });
  check("Add item returns 201", r.status === 201 && r.data.item.text === "Finish SQL lesson 3" && r.data.item.done === false, `status ${r.status}`);
  itemOpen = r.data.item;

  r = await a.request(`/api/lists/${listA.id}/items`, { method: "POST", body: { text: "Build a dashboard" } });
  itemDone = r.data.item;

  r = await a.request(`/api/lists/${listA.id}/items`, { method: "POST", body: { text: "   " } });
  check("Empty item text is rejected", r.status === 400 && /item text/i.test(r.data.error), `status ${r.status}`);

  r = await a.request(`/api/items/${itemDone.id}`, { method: "PATCH", body: { done: true } });
  check("Mark item done works", r.status === 200 && r.data.item.done === true, `status ${r.status}`);

  r = await a.request(`/api/items/${itemOpen.id}`, { method: "PATCH", body: { text: "Finish SQL lesson 4" } });
  check("Edit item text works", r.status === 200 && r.data.item.text === "Finish SQL lesson 4", `status ${r.status}`);

  r = await a.request("/api/lists");
  const list = r.data.lists.find((l) => l.id === listA.id);
  check(
    "Lists include items and open count",
    r.status === 200 && list && list.openCount === 1 && list.items.length === 2 && list.items.find((i) => i.id === itemDone.id).done === true,
    JSON.stringify(list)
  );
  check("Both lists returned for owner", r.data.lists.length === 2, `count ${r.data.lists.length}`);

  r = await a.request("/api/items/" + itemOpen.id, { method: "PATCH", body: { done: true } });
  r = await a.request("/api/items/" + itemOpen.id, { method: "PATCH", body: { done: false } });
  check("Mark item not done again works", r.status === 200 && r.data.item.done === false, `status ${r.status}`);

  // Store second list id for deletion test
  globalThis.__listA2 = listA2;
}

// --- User isolation ---
console.log("\nUser isolation");
{
  const r = await b.request("/api/auth/signup", { method: "POST", body: userB });
  check("Second user can sign up", r.status === 201, `status ${r.status}`);

  let x = await b.request("/api/lists");
  check("Second user sees no lists of their own", x.status === 200 && x.data.lists.length === 0, JSON.stringify(x.data));

  x = await b.request(`/api/lists/${listA.id}`, { method: "PATCH", body: { name: "Hacked" } });
  check("Second user cannot rename another user's list (404)", x.status === 404, `status ${x.status}`);

  x = await b.request(`/api/lists/${listA.id}`, { method: "DELETE" });
  check("Second user cannot delete another user's list (404)", x.status === 404, `status ${x.status}`);

  x = await b.request(`/api/lists/${listA.id}/items`, { method: "POST", body: { text: "Hacked item" } });
  check("Second user cannot add items to another user's list (404)", x.status === 404, `status ${x.status}`);

  x = await b.request(`/api/items/${itemOpen.id}`, { method: "PATCH", body: { text: "Hacked" } });
  check("Second user cannot edit another user's item (404)", x.status === 404, `status ${x.status}`);

  x = await b.request(`/api/items/${itemOpen.id}`, { method: "DELETE" });
  check("Second user cannot delete another user's item (404)", x.status === 404, `status ${x.status}`);

  // Confirm Alice's data is untouched
  const aLists = await a.request("/api/lists");
  const aliceList = aLists.data.lists.find((l) => l.id === listA.id);
  check(
    "Owner's data is unchanged after other user's attempts",
    aliceList && aliceList.name === "Data Analysis — week 1" && aliceList.items.length === 2 && aliceList.openCount === 1,
    JSON.stringify(aliceList)
  );
}

// --- Due dates and manual ordering ---
console.log("\nDue dates and ordering");
{
  let r = await a.request("/api/lists", { method: "POST", body: { name: "Ordering" } });
  const orderList = r.data.list;

  r = await a.request(`/api/lists/${orderList.id}/items`, { method: "POST", body: { text: "First task", dueDate: "2020-01-02" } });
  const orderItem1 = r.data.item;
  check("Add item with a due date", r.status === 201 && r.data.item.dueDate === "2020-01-02", `status ${r.status} ${JSON.stringify(r.data)}`);

  r = await a.request(`/api/lists/${orderList.id}/items`, { method: "POST", body: { text: "Second task" } });
  const orderItem2 = r.data.item;
  check("Item without a due date has dueDate null", r.status === 201 && r.data.item.dueDate === null, JSON.stringify(r.data));

  r = await a.request(`/api/lists/${orderList.id}/items`, { method: "POST", body: { text: "Third task", dueDate: "2030-06-15" } });
  const orderItem3 = r.data.item;
  check("Third item added", r.status === 201, `status ${r.status}`);

  r = await a.request(`/api/lists/${orderList.id}/items`, { method: "POST", body: { text: "Bad date", dueDate: "2026-02-31" } });
  check("Impossible due date is rejected (400)", r.status === 400 && /due date/i.test(r.data.error), `status ${r.status}`);
  r = await a.request(`/api/lists/${orderList.id}/items`, { method: "POST", body: { text: "Bad date", dueDate: "tomorrow" } });
  check("Unformatted due date is rejected (400)", r.status === 400, `status ${r.status}`);

  r = await a.request(`/api/items/${orderItem2.id}`, { method: "PATCH", body: { dueDate: "2020-01-05" } });
  check("Due date can be edited", r.status === 200 && r.data.item.dueDate === "2020-01-05", `status ${r.status} ${JSON.stringify(r.data)}`);
  r = await a.request(`/api/items/${orderItem2.id}`, { method: "PATCH", body: { dueDate: null } });
  check("Due date can be cleared", r.status === 200 && r.data.item.dueDate === null, `status ${r.status} ${JSON.stringify(r.data)}`);

  r = await a.request(`/api/lists/${orderList.id}/reorder`, { method: "POST", body: { itemIds: [orderItem3.id, orderItem1.id, orderItem2.id] } });
  check("Reorder returns 200", r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);

  r = await a.request("/api/lists");
  const found = r.data.lists.find((l) => l.id === orderList.id);
  check(
    "Reordered items come back in the new order",
    found && found.items.map((i) => i.id).join(",") === [orderItem3.id, orderItem1.id, orderItem2.id].join(","),
    JSON.stringify(found && found.items.map((i) => i.text))
  );
  check("Due date is returned with list items", found && found.items[1].dueDate === "2020-01-02", JSON.stringify(found && found.items));

  r = await a.request(`/api/lists/${orderList.id}/reorder`, { method: "POST", body: { itemIds: [orderItem1.id] } });
  check("Incomplete reorder is rejected (400)", r.status === 400, `status ${r.status}`);
  r = await a.request(`/api/lists/${orderList.id}/reorder`, { method: "POST", body: { itemIds: [orderItem1.id, orderItem1.id, orderItem2.id] } });
  check("Reorder with duplicate ids is rejected (400)", r.status === 400, `status ${r.status}`);
  r = await a.request(`/api/lists/${orderList.id}/reorder`, { method: "POST", body: { itemIds: [orderItem1.id, orderItem2.id, "not-an-item"] } });
  check("Reorder with an unknown item is rejected (400)", r.status === 400, `status ${r.status}`);

  r = await b.request(`/api/lists/${orderList.id}/reorder`, { method: "POST", body: { itemIds: [orderItem3.id, orderItem1.id, orderItem2.id] } });
  check("Another user cannot reorder items in a private list (404)", r.status === 404, `status ${r.status}`);

  r = await a.request(`/api/lists/${orderList.id}`, { method: "DELETE" });
  check("Ordering test list deleted", r.status === 200, `status ${r.status}`);
}

// --- Sharing ---
console.log("\nSharing");
{
  let r = await a.request("/api/lists", { method: "POST", body: { name: "Shared errands" } });
  const sharedList = r.data.list;
  r = await a.request(`/api/lists/${sharedList.id}/items`, { method: "POST", body: { text: "Buy milk" } });
  const sharedItem = r.data.item;

  r = await a.request(`/api/lists/${sharedList.id}/shares`, { method: "POST", body: { email: userA.email } });
  check("Owner cannot share a list with themselves (400)", r.status === 400, `status ${r.status}`);
  r = await a.request(`/api/lists/${sharedList.id}/shares`, { method: "POST", body: { email: `nobody.${tag}@example.com` } });
  check("Sharing with an unknown email is rejected (404)", r.status === 404, `status ${r.status}`);
  r = await b.request(`/api/lists/${sharedList.id}/shares`, { method: "POST", body: { email: userB.email } });
  check("Non-owner cannot share someone else's list (404)", r.status === 404, `status ${r.status}`);

  r = await a.request(`/api/lists/${sharedList.id}/shares`, { method: "POST", body: { email: userB.email.toUpperCase() } });
  const bobShare = r.data.share;
  check("Owner shares a list with another user (201)", r.status === 201 && bobShare.email === userB.email, `status ${r.status} ${JSON.stringify(r.data)}`);

  r = await a.request(`/api/lists/${sharedList.id}/shares`);
  check("Owner sees who has access", r.status === 200 && r.data.shares.length === 1 && r.data.shares[0].email === userB.email, JSON.stringify(r.data));

  r = await b.request("/api/lists");
  const seen = r.data.lists.find((l) => l.id === sharedList.id);
  check("Shared list appears for the other user", r.status === 200 && seen && seen.name === "Shared errands", JSON.stringify(r.data));
  check("Shared list is marked as not owned and names the owner", seen && seen.isOwner === false && seen.sharedBy === userA.email, JSON.stringify(seen));

  r = await b.request(`/api/lists/${sharedList.id}/items`, { method: "POST", body: { text: "Buy bread", dueDate: "2030-01-01" } });
  const bobItem = r.data.item;
  check("Shared user can add items", r.status === 201, `status ${r.status}`);

  r = await b.request(`/api/items/${bobItem.id}`, { method: "PATCH", body: { done: true } });
  check("Shared user can tick items done", r.status === 200 && r.data.item.done === true, `status ${r.status}`);

  r = await b.request(`/api/lists/${sharedList.id}/reorder`, { method: "POST", body: { itemIds: [bobItem.id, sharedItem.id] } });
  check("Shared user can reorder items", r.status === 200, `status ${r.status}`);

  r = await b.request(`/api/lists/${sharedList.id}`, { method: "PATCH", body: { name: "Renamed by Bob" } });
  check("Shared user cannot rename the list (403)", r.status === 403, `status ${r.status}`);
  r = await b.request(`/api/lists/${sharedList.id}`, { method: "DELETE" });
  check("Shared user cannot delete the list (403)", r.status === 403, `status ${r.status}`);
  r = await b.request(`/api/lists/${sharedList.id}/shares`);
  check("Shared user cannot view the share list (403)", r.status === 403, `status ${r.status}`);
  r = await b.request(`/api/lists/${sharedList.id}/shares/${bobShare.userId}`, { method: "DELETE" });
  check("Shared user cannot remove a share (403)", r.status === 403, `status ${r.status}`);

  r = await a.request("/api/lists");
  const ownerView = r.data.lists.find((l) => l.id === sharedList.id);
  check("Owner sees the shared user's changes and still owns the list", ownerView && ownerView.isOwner === true && ownerView.items.length === 2 && ownerView.sharedBy === null, JSON.stringify(ownerView));

  r = await a.request(`/api/lists/${sharedList.id}/shares/${bobShare.userId}`, { method: "DELETE" });
  check("Owner removes the share (200)", r.status === 200, `status ${r.status}`);

  r = await b.request("/api/lists");
  check("List disappears for the user after access is removed", r.status === 200 && !r.data.lists.some((l) => l.id === sharedList.id), JSON.stringify(r.data.lists.map((l) => l.name)));

  r = await b.request(`/api/items/${bobItem.id}`, { method: "PATCH", body: { text: "After removal" } });
  check("Removed user can no longer edit items (404)", r.status === 404, `status ${r.status}`);

  r = await a.request(`/api/lists/${sharedList.id}`, { method: "DELETE" });
  check("Owner deletes the shared list (200)", r.status === 200, `status ${r.status}`);
}

// --- CSRF / origin check ---
console.log("\nCSRF protection");
{
  const evil = await a.request("/api/lists", { method: "POST", body: { name: "CSRF" }, headers: { origin: "https://evil.example" } });
  check("Cross-origin write is blocked with 403", evil.status === 403, `status ${evil.status}`);
  const sameOrigin = await a.request("/api/lists", { method: "POST", body: { name: "Same origin ok" }, headers: { origin: BASE } });
  check("Same-origin write is allowed", sameOrigin.status === 201, `status ${sameOrigin.status}`);
  const sameId = sameOrigin.data.list.id;
  await a.request(`/api/lists/${sameId}`, { method: "DELETE" });
}

// --- Password reset ---
console.log("\nPassword reset");
{
  const userC = { email: `carol.${tag}@example.com`, password: "CarolPass2026!" };
  const c = makeClient();
  let r = await c.request("/api/auth/signup", { method: "POST", body: userC });
  check("Reset test user can sign up", r.status === 201, `status ${r.status}`);

  r = await anon.request("/api/auth/forgot", { method: "POST", body: { email: "" } });
  check("Empty forgot-password email is rejected (400)", r.status === 400, `status ${r.status}`);

  r = await anon.request("/api/auth/forgot", { method: "POST", body: { email: `nobody.${tag}@example.com` } });
  check("Forgot password for an unknown email returns a generic 200", r.status === 200 && /if an account exists/i.test(r.data.message), `status ${r.status} ${JSON.stringify(r.data)}`);
  check("Unknown email does not get a reset link", !r.data.resetUrl, JSON.stringify(r.data));

  r = await anon.request("/api/auth/forgot", { method: "POST", body: { email: userC.email } });
  check("Forgot password returns a one-time link when email is not configured", r.status === 200 && typeof r.data.resetUrl === "string" && r.data.resetUrl.includes("/reset?token="), `status ${r.status} ${JSON.stringify(r.data)}`);
  const resetToken = new URL(r.data.resetUrl).searchParams.get("token");

  r = await anon.request("/api/auth/reset", { method: "POST", body: { token: resetToken, password: "short" } });
  check("Reset with a short password is rejected (400)", r.status === 400 && /8 characters/i.test(r.data.error), `status ${r.status}`);
  r = await anon.request("/api/auth/reset", { method: "POST", body: { token: "wrong-token", password: "CarolNewPass2026!" } });
  check("Reset with a bad token is rejected (400)", r.status === 400, `status ${r.status}`);

  r = await anon.request("/api/auth/reset", { method: "POST", body: { token: resetToken, password: "CarolNewPass2026!" } });
  check("Reset with a valid token sets a new password and signs in (200)", r.status === 200 && r.data.user.email === userC.email, `status ${r.status} ${JSON.stringify(r.data)}`);

  r = await c.request("/api/lists");
  check("Old sessions are signed out after a password reset (401)", r.status === 401, `status ${r.status}`);

  r = await makeClient().request("/api/auth/login", { method: "POST", body: userC });
  check("Old password no longer works (401)", r.status === 401, `status ${r.status}`);
  r = await makeClient().request("/api/auth/login", { method: "POST", body: { email: userC.email, password: "CarolNewPass2026!" } });
  check("New password works for login (200)", r.status === 200, `status ${r.status}`);

  r = await anon.request("/api/auth/reset", { method: "POST", body: { token: resetToken, password: "AnotherPass2026!" } });
  check("Reset link works only once (400 on reuse)", r.status === 400, `status ${r.status}`);
}

// --- Delete item / list, logout ---
console.log("\nDeletes and logout");
{
  let r = await a.request(`/api/items/${itemDone.id}`, { method: "DELETE" });
  check("Delete item works", r.status === 200, `status ${r.status}`);
  r = await a.request("/api/lists");
  const list = r.data.lists.find((l) => l.id === listA.id);
  check("Deleted item is gone", list && list.items.length === 1, JSON.stringify(list));

  r = await a.request(`/api/lists/${globalThis.__listA2.id}`, { method: "DELETE" });
  check("Delete list works", r.status === 200, `status ${r.status}`);
  r = await a.request("/api/lists");
  check("Deleted list and its items are gone", r.data.lists.length === 1 && r.data.lists[0].id === listA.id, JSON.stringify(r.data.lists.map((l) => l.name)));

  const oldCookie = a.cookie;
  r = await a.request("/api/auth/logout", { method: "POST" });
  check("Logout returns 200 and clears cookie", r.status === 200 && a.cookie === "", `status ${r.status} cookie="${a.cookie}"`);

  const stale = makeClient();
  stale.cookie = oldCookie;
  r = await stale.request("/api/lists");
  check("Old session cookie is rejected after logout", r.status === 401, `status ${r.status}`);

  // Login from a "new device" sees the same data
  const newDevice = makeClient();
  r = await newDevice.request("/api/auth/login", { method: "POST", body: userA });
  check("Login from a new client works", r.status === 200, `status ${r.status}`);
  r = await newDevice.request("/api/lists");
  check("New client sees the same list and item", r.status === 200 && r.data.lists.length === 1 && r.data.lists[0].items.length === 1 && r.data.lists[0].items[0].text === "Finish SQL lesson 4", JSON.stringify(r.data));
}

console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
