import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, collectionGroup, doc, addDoc, getDoc, getDocs, setDoc, updateDoc,
  onSnapshot, query, where, orderBy, serverTimestamp, arrayUnion, increment, writeBatch,
  deleteField, Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, LOGIN_DOMAIN } from "./firebase-config.js";
import { renderRich, FORMAT_HELP } from "./richtext.js";

/* ───────────────────────── constants ───────────────────────── */

const DEFAULT_ROLES = [
  "Design Verification", "Chip Design (RTL)", "DFT", "Physical Design",
  "Embedded SW", "Validation", "Post-Silicon", "Architecture",
  "Analog / Mixed-Signal", "FPGA", "Firmware", "CAD / EDA",
];
const DEFAULT_COMPANIES = [
  "Nvidia", "Intel", "Apple", "Qualcomm", "Marvell", "Broadcom", "AMD",
  "Google", "Amazon (Annapurna)", "Microsoft", "Mobileye", "Hailo", "Arm",
  "Synopsys", "Cadence", "Samsung", "MediaTek",
];
const SHARED_USERNAMES = ["team"];   // logins shared by several people (no automatic name)
const PAGE = 25;                     // questions rendered per "page" while scrolling
const MAX_IMG_CHARS = 700_000;       // keep each image well under Firestore's 1 MiB doc limit
const BIN_DAYS = 30;                 // recycle-bin retention
const DAY = 86_400_000;
const LEVELS = [1, 2, 3, 4, 5];
const LEVEL_NAMES = { 1: "Easy", 2: "Medium-easy", 3: "Medium", 4: "Hard", 5: "Very hard" };

/* ───────────────────────── firebase ───────────────────────── */

const configured = !String(firebaseConfig.apiKey).includes("PASTE");
const app = configured ? initializeApp(firebaseConfig) : null;
const auth = configured ? getAuth(app) : null;
const db = configured ? getFirestore(app) : null;
const tagsRef = () => doc(db, "meta", "tags");
const qRef = (id) => doc(db, "questions", id);

/* ───────────────────────── helpers ───────────────────────── */

const $ = (id) => document.getElementById(id);

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

function toast(msg, ms = 2500, action = null) {
  $("toast-msg").textContent = msg;
  const b = $("toast-action");
  b.classList.toggle("hidden", !action);
  if (action) {
    b.textContent = action.label;
    b.onclick = () => { $("toast").classList.add("hidden"); action.fn(); };
  }
  $("toast").classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => $("toast").classList.add("hidden"), ms);
}

const fail = (err) => { console.error(err); toast("Failed: " + (err.code || err.message), 5000); };
const millis = (ts) => (ts?.toMillis ? ts.toMillis() : Date.now());
const fmtDate = (ts) =>
  new Date(millis(ts)).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const snippet = (t, n = 160) => (t || "(drawing only)").replace(/\s+/g, " ").trim().slice(0, n);

const currentUsername = () => auth?.currentUser?.email?.split("@")[0] || "";
const myName = () => {
  const typed = $("my-name").value.trim();
  if (typed) return typed;
  const u = currentUsername();
  return SHARED_USERNAMES.includes(u) ? "" : u;
};

/** A Set persisted in this browser's localStorage. */
function localSet(key) {
  const s = new Set(JSON.parse(localStorage.getItem(key) || "[]"));
  s.save = () => localStorage.setItem(key, JSON.stringify([...s]));
  return s;
}
const favs = localSet("iq-fav");
const done = localSet("iq-done");

const searchWords = () => state.f.text.toLowerCase().split(/\s+/).filter(Boolean);
const levelTag = (d) => h("span", { class: `tag level lv${d}`, title: LEVEL_NAMES[d] }, `Level ${d}/5`);

/* ───────────────────────── state ───────────────────────── */

const state = {
  all: [],          // every question doc, including ones in the recycle bin
  questions: [],    // live questions only
  roles: [],
  companies: [],
  solText: new Map(), // questionId -> all solution text (for search)
  f: {
    text: "", roles: new Set(), companies: new Set(), levels: new Set(),
    unanswered: false, fav: false, notdone: false, sort: "new",
  },
  shown: PAGE,
  selected: localSet("iq-selected"),
};
const cards = new Map(); // questionId -> card handle
let dataUnsubs = [];

/* ───────────────────────── auth ───────────────────────── */

$("my-name").value = localStorage.getItem("iq-name") || "";
$("my-name").addEventListener("input", () => localStorage.setItem("iq-name", $("my-name").value.trim()));

if (!configured) {
  $("login-view").classList.remove("hidden");
  $("login-error").textContent = "Firebase is not configured yet: fill in firebase-config.js (see README).";
} else {
  onAuthStateChanged(auth, (user) => {
    if (user) {
      $("login-view").classList.add("hidden");
      $("app-view").classList.remove("hidden");
      $("my-name").placeholder = myName() ? `Your name (${myName()})` : "Your name (optional)";
      startData();
    } else {
      stopData();
      $("app-view").classList.add("hidden");
      $("login-view").classList.remove("hidden");
    }
  });
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!configured) return;
  const u = $("login-user").value.trim();
  const email = u.includes("@") ? u : `${u}@${LOGIN_DOMAIN}`;
  $("login-error").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, email, $("login-pass").value);
    $("login-pass").value = "";
  } catch {
    $("login-error").textContent = "Wrong username or password.";
  }
});

/* ───────────────────────── live data ───────────────────────── */

function startData() {
  stopData();
  let firstLoad = true;

  dataUnsubs.push(onSnapshot(tagsRef(), (snap) => {
    if (!snap.exists()) {
      setDoc(tagsRef(), { roles: DEFAULT_ROLES, companies: DEFAULT_COMPANIES });
      return;
    }
    const d = snap.data();
    state.roles = d.roles || [];
    state.companies = [...(d.companies || [])].sort((a, b) => a.localeCompare(b));
    renderFilterChips();
    renderModalTags();
  }, onDataError));

  const q = query(collection(db, "questions"), orderBy("createdAt", "desc"));
  dataUnsubs.push(onSnapshot(q, (snap) => {
    state.all = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
    state.questions = state.all.filter((x) => !x.deletedAt);
    renderFilterChips();
    renderFeed();
    if (isOpen("bin-modal")) renderBin();
    if (firstLoad) {
      firstLoad = false;
      handleHash();
      purgeOld().catch((err) => console.warn("purge failed", err));
    }
  }, onDataError));

  // all solution texts, so search also finds words that only appear in solutions
  dataUnsubs.push(onSnapshot(collectionGroup(db, "solutions"), (snap) => {
    const m = new Map();
    snap.docs.forEach((d) => {
      const id = d.ref.parent.parent.id;
      m.set(id, (m.get(id) || "") + " " + (d.data().text || ""));
    });
    state.solText = m;
    if (state.f.text) renderFeed();
  }, (err) => console.warn("Solution search unavailable (re-publish firestore.rules?)", err)));
}

function stopData() {
  dataUnsubs.forEach((u) => u());
  dataUnsubs = [];
  for (const c of cards.values()) c.unsub?.();
  cards.clear();
  $("feed").replaceChildren();
}

function onDataError(err) {
  console.error(err);
  toast("Could not load data: " + (err.code || err.message), 6000);
}

/* ───────────────────────── filters ───────────────────────── */

function allTags(kind) {
  const base = kind === "roles" ? state.roles : state.companies;
  const extra = new Set();
  state.questions.forEach((q) => (q[kind] || []).forEach((t) => { if (!base.includes(t)) extra.add(t); }));
  return [...base, ...[...extra].sort()];
}

function refilter() {
  state.shown = PAGE;
  renderFilterChips();
  renderFeed();
}

function renderFilterChips() {
  renderChipRow($("role-filters"), "roles", state.f.roles);
  renderChipRow($("company-filters"), "companies", state.f.companies);

  const lv = state.f.levels;
  $("level-filters").replaceChildren(...LEVELS.map((d) => {
    const n = state.questions.filter((q) => q.difficulty === d).length;
    return h("button", {
      class: `chip level lv${d} ${lv.has(d) ? "on" : ""}`, title: LEVEL_NAMES[d],
      onclick: () => { lv.has(d) ? lv.delete(d) : lv.add(d); refilter(); },
    }, `${d} · ${LEVEL_NAMES[d]}`, n ? h("span", { class: "chip-n" }, ` ${n}`) : null);
  }));
}

function renderChipRow(container, kind, selected) {
  const counts = {};
  state.questions.forEach((q) => (q[kind] || []).forEach((t) => (counts[t] = (counts[t] || 0) + 1)));
  container.replaceChildren(...allTags(kind).map((t) =>
    h("button", {
      class: `chip ${kind === "companies" ? "company" : ""} ${selected.has(t) ? "on" : ""}`,
      onclick: () => { selected.has(t) ? selected.delete(t) : selected.add(t); refilter(); },
    }, t, counts[t] ? h("span", { class: "chip-n" }, ` ${counts[t]}`) : null)
  ));
}

let searchTimer;
$("search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.f.text = e.target.value.trim(); state.shown = PAGE; renderFeed(); }, 150);
});
$("sort").addEventListener("change", (e) => { state.f.sort = e.target.value; renderFeed(); });
for (const [id, key] of [["f-unanswered", "unanswered"], ["f-fav", "fav"], ["f-notdone", "notdone"]]) {
  $(id).addEventListener("change", (e) => { state.f[key] = e.target.checked; state.shown = PAGE; renderFeed(); });
}

function clearFilters() {
  const f = state.f;
  f.roles.clear(); f.companies.clear(); f.levels.clear();
  f.text = ""; f.unanswered = f.fav = f.notdone = false;
  $("search").value = "";
  ["f-unanswered", "f-fav", "f-notdone"].forEach((id) => ($(id).checked = false));
  refilter();
}
$("clear-filters").addEventListener("click", clearFilters);

function matches(q) {
  const f = state.f;
  if (f.roles.size && !(q.roles || []).some((r) => f.roles.has(r))) return false;
  if (f.companies.size && !(q.companies || []).some((c) => f.companies.has(c))) return false;
  if (f.levels.size && !f.levels.has(q.difficulty)) return false;
  if (f.unanswered && (q.solutionCount || 0) > 0) return false;
  if (f.fav && !favs.has(q.id)) return false;
  if (f.notdone && done.has(q.id)) return false;
  const words = searchWords();
  if (words.length) {
    const hay = [q.text, q.author, ...(q.roles || []), ...(q.companies || []), state.solText.get(q.id)]
      .join(" ").toLowerCase();
    if (!words.every((w) => hay.includes(w))) return false;
  }
  return true;
}

const sorters = {
  new: (a, b) => millis(b.createdAt) - millis(a.createdAt),
  old: (a, b) => millis(a.createdAt) - millis(b.createdAt),
  sol: (a, b) => (b.solutionCount || 0) - (a.solutionCount || 0) || millis(b.createdAt) - millis(a.createdAt),
  easy: (a, b) => (a.difficulty || 99) - (b.difficulty || 99) || millis(b.createdAt) - millis(a.createdAt),
  hard: (a, b) => (b.difficulty || 0) - (a.difficulty || 0) || millis(b.createdAt) - millis(a.createdAt),
};

/* ───────────────────────── feed ───────────────────────── */

let lastFiltered = [];

function renderFeed() {
  const feed = $("feed");
  lastFiltered = state.questions.filter(matches).sort(sorters[state.f.sort]);

  const alive = new Set(state.questions.map((q) => q.id));
  for (const [id, c] of cards) if (!alive.has(id)) { c.unsub?.(); c.el.remove(); cards.delete(id); }

  const els = lastFiltered.slice(0, state.shown).map((q) => {
    const c = cards.get(q.id) || makeCard(q.id);
    fillCard(c, q);
    return c.el;
  });
  const same = els.length === feed.children.length && els.every((el, i) => feed.children[i] === el);
  if (!same) feed.replaceChildren(...els);

  const total = state.questions.length;
  const n = lastFiltered.length;
  $("result-count").textContent = n === total ? `${total} question${total === 1 ? "" : "s"}` : `${n} of ${total} questions`;
  $("empty-state").classList.toggle("hidden", n > 0);
  $("empty-state").textContent = total
    ? "No questions match. Try different filters."
    : "No questions yet. Click \"＋ Add question\" to add the first one.";
  const f = state.f;
  const filtering = f.roles.size || f.companies.size || f.levels.size || f.text || f.unanswered || f.fav || f.notdone;
  $("clear-filters").classList.toggle("hidden", !filtering);
  $("select-shown").classList.toggle("hidden", n === 0);
  renderSelBar();
}

// infinite scroll: render more cards when the bottom comes into view
new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && state.shown < lastFiltered.length) {
    state.shown += PAGE;
    renderFeed();
  }
}, { rootMargin: "600px" }).observe($("feed-sentinel"));

function makeCard(qid) {
  const body = h("div");
  const toggle = h("button", { class: "link-btn" });
  const panel = h("div", { class: "sol-panel hidden" });
  const sel = h("input", { type: "checkbox", title: "Select for PDF export" });
  const el = h("article", { class: "card", id: `q-${qid}` },
    h("label", { class: "card-select" }, sel),
    h("div", { class: "card-main" }, body, h("div", { class: "sol-toggle" }, toggle), panel));
  const c = { qid, el, body, toggle, panel, sel, open: false, unsub: null, sig: "", solDocs: null };
  sel.addEventListener("change", () => setSelected(qid, sel.checked));
  toggle.addEventListener("click", () => toggleSolutions(c));
  cards.set(qid, c);
  return c;
}

function fillCard(c, q) {
  c.q = q;
  c.sel.checked = state.selected.has(q.id);
  c.el.classList.toggle("selected", c.sel.checked);
  const words = searchWords();
  const isFav = favs.has(q.id), isDone = done.has(q.id);
  const sig = JSON.stringify([q.text, q.roles, q.companies, q.difficulty, q.imageIds, q.author,
    millis(q.createdAt), !!q.updatedAt, words, isFav, isDone]);
  if (sig !== c.sig) {
    c.sig = sig;
    c.body.replaceChildren(
      h("div", { class: "card-meta" },
        h("span", {}, [q.author ? `${q.author} · ` : "", fmtDate(q.createdAt), q.updatedAt ? " · edited" : ""].join("")),
        h("span", { class: "card-actions" },
          h("button", {
            class: `icon-toggle fav ${isFav ? "on" : ""}`, title: isFav ? "Remove from my favourites" : "Add to my favourites",
            onclick: () => toggleLocal(favs, q.id),
          }, isFav ? "★" : "☆"),
          h("button", {
            class: `icon-toggle done ${isDone ? "on" : ""}`, title: isDone ? "Practiced (click to undo)" : "Mark as practiced",
            onclick: () => toggleLocal(done, q.id),
          }, isDone ? "✔ Practiced" : "✔"),
          h("button", { class: "link-btn", title: "Copy a link to this question", onclick: () => copyLink(q.id) }, "🔗"),
          h("button", { class: "link-btn", onclick: () => openQuestionModal(c.q) }, "Edit"),
          h("button", { class: "link-btn danger", onclick: () => deleteQuestion(c.q) }, "Delete"),
        ),
      ),
      q.text ? h("div", { class: "q-text" }, renderRich(q.text, words)) : null,
      renderImages(q.imageIds),
      h("div", { class: "tags" },
        q.difficulty ? levelTag(q.difficulty) : null,
        (q.roles || []).map((r) => h("span", { class: "tag" }, r)),
        (q.companies || []).map((co) => h("span", { class: "tag company" }, "🏢 " + co)),
      ),
    );
  }
  if (c.open && c.solDocs && c.lastBest !== (q.bestSolutionId || null)) renderSolList(c);
  updateToggle(c);
}

function toggleLocal(set, id) {
  set.has(id) ? set.delete(id) : set.add(id);
  set.save();
  renderFeed();
}

function updateToggle(c) {
  const n = c.q.solutionCount || 0;
  c.toggle.textContent = c.open
    ? "▴ Hide solutions"
    : n ? `▾ Show solutions (${n})` : "＋ No solutions yet: add one";
}

/* ───────────────────────── solutions ───────────────────────── */

function toggleSolutions(c) {
  c.open = !c.open;
  updateToggle(c);
  c.panel.classList.toggle("hidden", !c.open);
  if (!c.open) { c.unsub?.(); c.unsub = null; c.solDocs = null; c.panel.replaceChildren(); return; }

  c.solList = h("div", { class: "sol-panel hidden" });
  const composer = makeComposer("Write a solution… (paste screenshots too)", 4);
  const publish = h("button", { class: "btn primary small" }, "Publish solution");
  publish.addEventListener("click", async () => {
    const text = composer.ta.value.trim();
    if (!text && !composer.attach.items.length) return toast("Write something or add a drawing first.");
    publish.disabled = true;
    try {
      const imageIds = await saveImages(composer.attach.items);
      const b = writeBatch(db);
      b.set(doc(collection(qRef(c.qid), "solutions")), {
        text, imageIds, author: myName(), createdAt: serverTimestamp(),
      });
      b.update(qRef(c.qid), { solutionCount: increment(1) });
      await b.commit();
      composer.reset();
      toast("Solution published");
    } catch (err) { fail(err); }
    publish.disabled = false;
  });

  c.panel.replaceChildren(c.solList, h("div", { class: "sol-compose" },
    composer.el, h("div", { class: "sol-compose-foot" }, publish)));

  const sq = query(collection(qRef(c.qid), "solutions"), orderBy("createdAt", "asc"));
  c.unsub = onSnapshot(sq, (snap) => { c.solDocs = snap.docs; renderSolList(c); }, onDataError);
}

function renderSolList(c) {
  const best = c.q.bestSolutionId || null;
  const words = searchWords();
  const docs = [...c.solDocs].sort((a, b) => (b.id === best) - (a.id === best));
  c.solList.replaceChildren(...docs.map((d) =>
    renderSolution(c, d.id, d.data({ serverTimestamps: "estimate" }), words, d.id === best)));
  c.solList.classList.toggle("hidden", !docs.length);
  c.lastBest = best;
}

/** Read-only view of a solution (used in the feed, practice mode). */
function solutionView(s, words, isBest, actions = null) {
  return h("div", { class: `solution ${isBest ? "best" : ""}` },
    h("div", { class: "card-meta" },
      h("span", {},
        isBest ? h("span", { class: "best-badge" }, "★ Best") : null,
        `${s.author ? s.author + " · " : ""}${fmtDate(s.createdAt)}${s.updatedAt ? " · edited" : ""}`),
      actions,
    ),
    s.text ? h("div", { class: "q-text" }, renderRich(s.text, words)) : null,
    renderImages(s.imageIds),
  );
}

function renderSolution(c, sid, s, words, isBest) {
  const box = h("div");
  const solRef = doc(qRef(c.qid), "solutions", sid);

  const view = () => box.replaceChildren(solutionView(s, words, isBest,
    h("span", { class: "card-actions" },
      h("button", {
        class: "link-btn", title: isBest ? "Remove the 'best' mark" : "Mark as the best solution",
        onclick: () => updateDoc(qRef(c.qid), { bestSolutionId: isBest ? null : sid }).catch(fail),
      }, isBest ? "Unmark best" : "★ Mark best"),
      h("button", { class: "link-btn", onclick: edit }, "Edit"),
      h("button", { class: "link-btn danger", onclick: remove }, "Delete"),
    )));

  function edit() {
    const composer = makeComposer("", 4);
    composer.ta.value = s.text || "";
    composer.attach.set((s.imageIds || []).map((id) => ({ id })));
    const save = h("button", { class: "btn primary small" }, "Save");
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        const imageIds = await saveImages(composer.attach.items);
        await updateDoc(solRef, { text: composer.ta.value.trim(), imageIds, updatedAt: serverTimestamp() });
        await deleteImages((s.imageIds || []).filter((id) => !imageIds.includes(id)));
      } catch (err) { fail(err); save.disabled = false; }
    });
    box.replaceChildren(h("div", { class: "solution" }, composer.el, h("div", { class: "modal-foot" },
      h("button", { class: "btn ghost small", onclick: view }, "Cancel"), save)));
  }

  async function remove() {
    const t = { qid: c.qid, sid, data: s, qText: snippet(c.q.text, 140) };
    try {
      const b = writeBatch(db);
      b.set(doc(db, "trash", sid), { kind: "solution", ...t, deletedAt: serverTimestamp() });
      b.delete(solRef);
      b.update(qRef(c.qid), { solutionCount: increment(-1), ...(isBest ? { bestSolutionId: null } : {}) });
      await b.commit();
      toast("Solution moved to the recycle bin", 7000, { label: "Undo", fn: () => restoreSolution({ id: sid, ...t }) });
    } catch (err) { fail(err); }
  }

  view();
  return box;
}

/* ───────────────────────── delete / recycle bin ───────────────────────── */

async function deleteQuestion(q) {
  try {
    await updateDoc(qRef(q.id), { deletedAt: serverTimestamp() });
    toast("Question moved to the recycle bin", 7000, { label: "Undo", fn: () => restoreQuestion(q.id) });
  } catch (err) { fail(err); }
}

const restoreQuestion = (id) => updateDoc(qRef(id), { deletedAt: deleteField() }).catch(fail);

async function restoreSolution(t) {
  try {
    const b = writeBatch(db);
    b.set(doc(qRef(t.qid), "solutions", t.sid), t.data);
    b.delete(doc(db, "trash", t.id));
    b.update(qRef(t.qid), { solutionCount: increment(1) });
    await b.commit();
    trashItems = trashItems.filter((x) => x.id !== t.id);
    if (isOpen("bin-modal")) renderBin();
    toast("Solution restored");
  } catch (err) { fail(err); }
}

/** Remove a question for good: its solutions, binned solutions and all their images. */
async function hardDeleteQuestion(q) {
  const ref = qRef(q.id);
  const [sols, trashed] = await Promise.all([
    getDocs(collection(ref, "solutions")),
    getDocs(query(collection(db, "trash"), where("qid", "==", q.id))),
  ]);
  const refs = [ref, ...(q.imageIds || []).map((id) => doc(db, "images", id))];
  sols.forEach((s) => { refs.push(s.ref); (s.data().imageIds || []).forEach((id) => refs.push(doc(db, "images", id))); });
  trashed.forEach((t) => { refs.push(t.ref); (t.data().data?.imageIds || []).forEach((id) => refs.push(doc(db, "images", id))); });
  for (let i = 0; i < refs.length; i += 400) {
    const b = writeBatch(db);
    refs.slice(i, i + 400).forEach((r) => b.delete(r));
    await b.commit();
  }
  trashItems = trashItems.filter((t) => t.qid !== q.id);
}

async function hardDeleteTrash(t) {
  const b = writeBatch(db);
  b.delete(doc(db, "trash", t.id));
  (t.data?.imageIds || []).forEach((id) => b.delete(doc(db, "images", id)));
  await b.commit();
  trashItems = trashItems.filter((x) => x.id !== t.id);
}

let trashItems = [];
async function loadTrash() {
  const s = await getDocs(collection(db, "trash"));
  trashItems = s.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
}

/** Delete bin items older than BIN_DAYS (runs once after sign-in). */
async function purgeOld() {
  await loadTrash();
  const cutoff = Date.now() - BIN_DAYS * DAY;
  for (const q of state.all.filter((x) => x.deletedAt && millis(x.deletedAt) < cutoff)) await hardDeleteQuestion(q);
  for (const t of trashItems.filter((x) => millis(x.deletedAt) < cutoff)) await hardDeleteTrash(t);
}

function binEntries() {
  const qs = state.all.filter((q) => q.deletedAt).map((q) => ({ kind: "question", at: q.deletedAt, text: q.text, q }));
  const ss = trashItems.map((t) => ({ kind: "solution", at: t.deletedAt, text: t.data?.text, t }));
  return [...qs, ...ss].sort((a, b) => millis(b.at) - millis(a.at));
}

function renderBin() {
  const items = binEntries();
  const live = new Set(state.all.map((q) => q.id));
  $("bin-empty").disabled = !items.length;
  if (!items.length) { $("bin-list").replaceChildren(h("p", { class: "empty" }, "The recycle bin is empty.")); return; }

  $("bin-list").replaceChildren(...items.map((it) => {
    const daysLeft = Math.max(0, Math.ceil((millis(it.at) + BIN_DAYS * DAY - Date.now()) / DAY));
    const orphan = it.kind === "solution" && !live.has(it.t.qid);
    const restore = h("button", {
      class: "btn small", disabled: orphan, title: orphan ? "Its question was deleted for good" : null,
      onclick: () => (it.kind === "question" ? restoreQuestion(it.q.id) : restoreSolution(it.t)),
    }, "Restore");
    const forever = h("button", {
      class: "btn small ghost danger-text",
      onclick: async () => {
        if (!confirm("Delete this for good? This cannot be undone.")) return;
        try {
          it.kind === "question" ? await hardDeleteQuestion(it.q) : await hardDeleteTrash(it.t);
          renderBin();
        } catch (err) { fail(err); }
      },
    }, "Delete forever");
    return h("div", { class: "bin-row" },
      h("div", { class: "bin-main" },
        h("span", { class: `bin-kind ${it.kind}` }, it.kind === "question" ? "Question" : "Solution"),
        h("div", { class: "bin-text", dir: "auto" }, snippet(it.text)),
        it.kind === "solution" ? h("div", { class: "muted small", dir: "auto" }, "On: " + snippet(it.t.qText, 90)) : null,
        h("div", { class: "muted small" }, `Deleted ${fmtDate(it.at)} · removed for good in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`),
      ),
      h("div", { class: "bin-actions" }, restore, forever),
    );
  }));
}

$("bin-btn").addEventListener("click", async () => {
  closeMenu();
  $("bin-list").replaceChildren(h("p", { class: "muted" }, "Loading…"));
  openModal("bin-modal");
  try { await loadTrash(); renderBin(); } catch (err) { fail(err); }
});

$("bin-empty").addEventListener("click", async () => {
  const items = binEntries();
  if (!items.length || !confirm(`Delete all ${items.length} item(s) in the bin for good? This cannot be undone.`)) return;
  try {
    for (const it of items) it.kind === "question" ? await hardDeleteQuestion(it.q) : await hardDeleteTrash(it.t);
    renderBin();
    toast("Recycle bin emptied");
  } catch (err) { fail(err); }
});

/* ───────────────────────── images ───────────────────────── */

const imgData = new Map();     // id -> dataURL
const imgPending = new Map();  // id -> Promise<dataURL>

function loadImage(id) {
  if (imgData.has(id)) return Promise.resolve(imgData.get(id));
  if (!imgPending.has(id)) {
    imgPending.set(id, getDoc(doc(db, "images", id)).then((s) => {
      const data = s.data()?.data || "";
      imgData.set(id, data);
      return data;
    }));
  }
  return imgPending.get(id);
}

const imgObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    imgObserver.unobserve(e.target);
    loadImage(e.target.dataset.id).then((src) => { if (src) e.target.src = src; });
  }
}, { rootMargin: "400px" });

function imgEl(id) {
  const img = h("img", { alt: "drawing", "data-id": id });
  if (imgData.has(id)) img.src = imgData.get(id);
  else imgObserver.observe(img);
  img.addEventListener("click", () => openLightbox(img.src));
  return img;
}

function renderImages(ids) {
  if (!ids?.length) return null;
  return h("div", { class: "images" }, ids.map(imgEl));
}

async function saveImages(items) {
  const ids = [];
  for (const it of items) {
    if (it.id) { ids.push(it.id); continue; }
    const ref = await addDoc(collection(db, "images"), { data: it.data, createdAt: serverTimestamp() });
    imgData.set(ref.id, it.data);
    ids.push(ref.id);
  }
  return ids;
}

async function deleteImages(ids) {
  if (!ids.length) return;
  const b = writeBatch(db);
  ids.forEach((id) => b.delete(doc(db, "images", id)));
  await b.commit();
}

/** Draw a source onto a white canvas and export it small enough for Firestore. */
function compressImage(src, sx, sy, w, hgt, preferPng) {
  let scale = Math.min(1, 1600 / Math.max(w, hgt));
  for (let attempt = 0; attempt < 6; attempt++) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(hgt * scale));
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(src, sx, sy, w, hgt, 0, 0, c.width, c.height);
    if (preferPng) {
      const png = c.toDataURL("image/png");
      if (png.length <= MAX_IMG_CHARS) return png;
    }
    for (const quality of [0.85, 0.7, 0.55]) {
      const jpg = c.toDataURL("image/jpeg", quality);
      if (jpg.length <= MAX_IMG_CHARS) return jpg;
    }
    scale *= 0.75;
  }
  throw new Error("Image is too large");
}

async function fileToDataURL(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error("Not a readable image"));
      i.src = url;
    });
    return compressImage(img, 0, 0, img.naturalWidth, img.naturalHeight, file.type === "image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ───────────────────────── editor (write / preview) + attachments ───────────────────────── */

function makeEditor(placeholder, rows) {
  const ta = h("textarea", { rows, placeholder, dir: "auto" });
  const preview = h("div", { class: "preview hidden" });
  const tabW = h("button", { type: "button", class: "tab on" }, "Write");
  const tabP = h("button", { type: "button", class: "tab" }, "Preview");
  const show = (p) => {
    tabW.classList.toggle("on", !p); tabP.classList.toggle("on", p);
    ta.classList.toggle("hidden", p); preview.classList.toggle("hidden", !p);
    if (p) preview.replaceChildren(ta.value.trim() ? renderRich(ta.value) : h("p", { class: "muted" }, "Nothing to preview."));
    else ta.focus();
  };
  tabW.addEventListener("click", () => show(false));
  tabP.addEventListener("click", () => show(true));
  // Tab inserts spaces (handy for code); Shift+Tab still leaves the box
  ta.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end");
  });
  const el = h("div", { class: "editor" },
    h("div", { class: "editor-tabs" }, tabW, tabP, h("span", { class: "fmt-help", dir: "ltr" }, FORMAT_HELP)),
    ta, preview);
  return { el, ta, showWrite: () => show(false) };
}

function makeAttachments(pasteTarget) {
  let items = []; // { id } for saved images, { data } for new ones
  const list = h("div", { class: "attach-list" });
  const file = h("input", { type: "file", accept: "image/*", multiple: true, class: "hidden" });

  const add = (it) => { items.push(it); render(); };
  const addFiles = async (files) => {
    for (const f of files) {
      try { add({ data: await fileToDataURL(f) }); } catch (err) { toast(err.message); }
    }
  };

  file.addEventListener("change", async () => { await addFiles([...file.files]); file.value = ""; });
  pasteTarget.addEventListener("paste", (e) => {
    const imgs = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith("image/")).map((i) => i.getAsFile());
    if (!imgs.length) return;
    if (!e.clipboardData.getData("text/plain")) e.preventDefault();
    addFiles(imgs);
  });

  function render() {
    list.replaceChildren(...items.map((it, i) => {
      const img = h("img", { alt: "attachment" });
      if (it.data) img.src = it.data;
      else loadImage(it.id).then((src) => (img.src = src));
      return h("div", { class: "thumb" }, img,
        h("button", { type: "button", title: "Remove", onclick: () => { items.splice(i, 1); render(); } }, "✕"));
    }));
  }

  const el = h("div", {},
    h("div", { class: "attach-bar" },
      h("button", { type: "button", class: "btn small", onclick: () => openDrawPad((data) => add({ data })) }, "✏️ Draw"),
      h("button", { type: "button", class: "btn small", onclick: () => file.click() }, "🖼 Add image"),
      file,
    ),
    list,
  );

  return {
    el,
    get items() { return items; },
    set(newItems) { items = [...newItems]; render(); },
    clear() { items = []; render(); },
  };
}

function makeComposer(placeholder, rows) {
  const editor = makeEditor(placeholder, rows);
  const attach = makeAttachments(editor.ta);
  return {
    el: h("div", {}, editor.el, attach.el),
    ta: editor.ta, attach,
    reset() { editor.ta.value = ""; attach.clear(); editor.showWrite(); },
  };
}

/* ───────────────────────── add / edit question modal ───────────────────────── */

const qEditor = makeEditor("Write the interview question… (paste screenshots too)", 7);
$("q-editor").append(qEditor.el);
const qText = qEditor.ta;
const qAttach = makeAttachments(qText);
$("q-attach").append(qAttach.el);
const modalSel = { roles: new Set(), companies: new Set() };
let editing = null;
let modalDiff = null;

function renderDiffPicker() {
  $("q-diff").replaceChildren(...LEVELS.map((d) =>
    h("button", {
      type: "button", class: `lv${d} ${modalDiff === d ? "on" : ""}`, title: LEVEL_NAMES[d],
      onclick: () => { modalDiff = modalDiff === d ? null : d; renderDiffPicker(); },
    }, String(d))));
}

function openQuestionModal(q = null) {
  editing = q;
  $("q-modal-title").textContent = q ? "Edit question" : "Add question";
  $("q-publish").textContent = q ? "Save" : "Publish";
  qText.value = q?.text || "";
  qEditor.showWrite();
  qAttach.set((q?.imageIds || []).map((id) => ({ id })));
  modalSel.roles = new Set(q?.roles || []);
  modalSel.companies = new Set(q?.companies || []);
  modalDiff = q?.difficulty || null;
  renderDiffPicker();
  $("q-error").textContent = "";
  renderModalTags();
  openModal("q-modal");
  qText.focus();
}

function renderModalTags() {
  for (const kind of ["roles", "companies"]) {
    const sel = modalSel[kind];
    const tags = [...new Set([...allTags(kind), ...sel])];
    $(kind === "roles" ? "q-roles" : "q-companies").replaceChildren(...tags.map((t) => {
      const cb = h("input", { type: "checkbox", checked: sel.has(t) });
      cb.addEventListener("change", () => (cb.checked ? sel.add(t) : sel.delete(t)));
      return h("label", {}, cb, t);
    }));
  }
}

async function addTag(kind, input) {
  const v = input.value.trim().replace(/\s+/g, " ");
  if (!v) return;
  const existing = allTags(kind).find((t) => t.toLowerCase() === v.toLowerCase());
  const tag = existing || v;
  modalSel[kind].add(tag);
  input.value = "";
  if (!existing) {
    (kind === "roles" ? state.roles : state.companies).push(tag);
    try { await updateDoc(tagsRef(), { [kind]: arrayUnion(tag) }); }
    catch (err) { toast("Could not save new tag: " + err.message); }
  }
  renderModalTags();
  renderFilterChips();
}

$("new-role-btn").addEventListener("click", () => addTag("roles", $("new-role")));
$("new-company-btn").addEventListener("click", () => addTag("companies", $("new-company")));
$("new-role").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addTag("roles", e.target); } });
$("new-company").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addTag("companies", e.target); } });

$("add-btn").addEventListener("click", () => openQuestionModal());

$("q-publish").addEventListener("click", async () => {
  const text = qText.value.trim();
  if (!text && !qAttach.items.length) { $("q-error").textContent = "Write the question or add a drawing."; return; }
  if (!modalSel.roles.size) { $("q-error").textContent = "Pick at least one role."; return; }

  const btn = $("q-publish");
  btn.disabled = true;
  try {
    const imageIds = await saveImages(qAttach.items);
    const data = { text, imageIds, roles: [...modalSel.roles], companies: [...modalSel.companies], difficulty: modalDiff };
    if (editing) {
      await updateDoc(qRef(editing.id), { ...data, updatedAt: serverTimestamp() });
      await deleteImages((editing.imageIds || []).filter((id) => !imageIds.includes(id)));
      toast("Question updated");
    } else {
      await addDoc(collection(db, "questions"), {
        ...data, author: myName(), solutionCount: 0, createdAt: serverTimestamp(),
      });
      toast("Question published");
    }
    closeModal("q-modal");
  } catch (err) {
    console.error(err);
    $("q-error").textContent = "Failed: " + err.message;
  }
  btn.disabled = false;
});

/* ───────────────────────── practice mode ───────────────────────── */

let practiceCur = null;

function practicePool() {
  const skip = $("practice-skip").checked;
  return lastFiltered.filter((q) => !skip || !done.has(q.id));
}

function practiceNext() {
  const pool = practicePool();
  $("practice-pool").textContent = `${pool.length} question${pool.length === 1 ? "" : "s"} in the pool (from your current filters)`;
  $("practice-sols").replaceChildren();
  const has = pool.length > 0;
  ["practice-reveal", "practice-done", "practice-next"].forEach((id) => ($(id).disabled = !has));
  if (!has) {
    practiceCur = null;
    $("practice-body").replaceChildren(h("p", { class: "empty" },
      "No questions left. Change the filters, or untick \"Skip practiced\"."));
    return;
  }
  let q;
  do { q = pool[Math.floor(Math.random() * pool.length)]; } while (pool.length > 1 && q.id === practiceCur?.id);
  practiceCur = q;
  $("practice-body").replaceChildren(h("div", { class: "card practice-q" }, h("div", { class: "card-main" },
    h("div", { class: "tags" },
      q.difficulty ? levelTag(q.difficulty) : null,
      (q.roles || []).map((r) => h("span", { class: "tag" }, r)),
      (q.companies || []).map((co) => h("span", { class: "tag company" }, "🏢 " + co))),
    q.text ? h("div", { class: "q-text" }, renderRich(q.text)) : null,
    renderImages(q.imageIds),
  )));
  $("practice-reveal").textContent = q.solutionCount ? `Show solution${q.solutionCount > 1 ? "s" : ""}` : "No solution yet";
  $("practice-reveal").disabled = !q.solutionCount;
  updatePracticeDone();
}

function updatePracticeDone() {
  const d = practiceCur && done.has(practiceCur.id);
  $("practice-done").textContent = d ? "✔ Practiced" : "✔ Mark practiced";
  $("practice-done").classList.toggle("on-done", !!d);
}

$("practice-btn").addEventListener("click", () => { practiceCur = null; openModal("practice-modal"); practiceNext(); });
$("practice-next").addEventListener("click", practiceNext);
$("practice-skip").addEventListener("change", practiceNext);
$("practice-done").addEventListener("click", () => {
  if (!practiceCur) return;
  toggleLocal(done, practiceCur.id);
  updatePracticeDone();
});
$("practice-reveal").addEventListener("click", async () => {
  const q = practiceCur;
  if (!q) return;
  $("practice-reveal").disabled = true;
  try {
    const snap = await getDocs(query(collection(qRef(q.id), "solutions"), orderBy("createdAt", "asc")));
    const docs = [...snap.docs].sort((a, b) => (b.id === q.bestSolutionId) - (a.id === q.bestSolutionId));
    if (practiceCur !== q) return;
    $("practice-sols").replaceChildren(...(docs.length
      ? docs.map((d) => solutionView(d.data({ serverTimestamps: "estimate" }), [], d.id === q.bestSolutionId))
      : [h("p", { class: "muted" }, "No solution yet.")]));
  } catch (err) { fail(err); $("practice-reveal").disabled = false; }
});

/* ───────────────────────── links to a question ───────────────────────── */

const linkFor = (id) => `${location.origin}${location.pathname}#q=${id}`;

function copyLink(id) {
  navigator.clipboard.writeText(linkFor(id))
    .then(() => toast("Link copied: only people who can sign in can open it"))
    .catch(() => prompt("Copy this link:", linkFor(id)));
}

function handleHash() {
  const m = location.hash.match(/^#q=([\w-]+)/);
  if (!m || !state.all.length) return;
  const q = state.questions.find((x) => x.id === m[1]);
  if (!q) { toast("That question was not found (maybe it was deleted).", 5000); return; }
  if (!matches(q)) clearFilters();
  const idx = lastFiltered.findIndex((x) => x.id === q.id);
  if (idx >= state.shown) { state.shown = idx + PAGE; renderFeed(); }
  const c = cards.get(q.id);
  if (!c) return;
  c.el.scrollIntoView({ behavior: "smooth", block: "center" });
  c.el.classList.add("flash");
  setTimeout(() => c.el.classList.remove("flash"), 2500);
}
window.addEventListener("hashchange", handleHash);

/* ───────────────────────── selection + PDF export ───────────────────────── */

function setSelected(id, on) {
  on ? state.selected.add(id) : state.selected.delete(id);
  state.selected.save();
  const c = cards.get(id);
  if (c) { c.sel.checked = on; c.el.classList.toggle("selected", on); }
  renderSelBar();
}

function selectedQuestions() {
  // keep the current sort order; drop ids of questions that were deleted
  return state.questions.filter((q) => state.selected.has(q.id)).sort(sorters[state.f.sort]);
}

function renderSelBar() {
  const n = selectedQuestions().length;
  $("sel-bar").classList.toggle("hidden", n === 0);
  document.body.classList.toggle("has-selection", n > 0);
  $("sel-count").textContent = `${n} selected`;
}

$("select-shown").addEventListener("click", () => {
  lastFiltered.forEach((q) => state.selected.add(q.id));
  state.selected.save();
  renderFeed();
});

$("sel-clear").addEventListener("click", () => {
  state.selected.clear();
  state.selected.save();
  renderFeed();
});

$("exp-pdf").addEventListener("click", async () => {
  const qs = selectedQuestions();
  if (!qs.length) return;
  const withSol = $("exp-sol").checked;
  const withTags = $("exp-tags").checked;
  const title = $("exp-title").value.trim() || "Interview questions";
  const btn = $("exp-pdf");
  btn.disabled = true;
  btn.textContent = "Preparing…";

  try {
    const sols = withSol
      ? await Promise.all(qs.map((q) =>
          getDocs(query(collection(qRef(q.id), "solutions"), orderBy("createdAt", "asc")))
            .then((snap) => [...snap.docs]
              .sort((a, b) => (b.id === q.bestSolutionId) - (a.id === q.bestSolutionId))
              .map((d) => d.data()))))
      : [];

    const allIds = [...qs.flatMap((q) => q.imageIds || []), ...sols.flat().flatMap((s) => s.imageIds || [])];
    await Promise.all(allIds.map(loadImage));

    const imgs = (ids) => ids?.length
      ? h("div", { class: "p-imgs" }, ids.map((id) => h("img", { src: imgData.get(id) || "" })))
      : null;

    const area = $("print-area");
    area.replaceChildren(
      h("h1", { dir: "auto" }, title),
      h("div", { class: "p-sub" }, `${qs.length} question${qs.length === 1 ? "" : "s"} · ${new Date().toLocaleDateString()}`),
      ...qs.map((q, i) => h("div", { class: "p-q" },
        h("div", { class: "p-head" }, h("span", { class: "p-num" }, `${i + 1}.`),
          h("div", { class: "p-text" }, q.text ? renderRich(q.text) : null)),
        imgs(q.imageIds),
        withTags ? h("div", { class: "p-tags" }, [
          q.difficulty ? `Level ${q.difficulty}/5` : null,
          (q.roles || []).join(", ") || null,
          (q.companies || []).length ? "Asked at: " + q.companies.join(", ") : null,
        ].filter(Boolean).join("  ·  ")) : null,
        withSol ? (sols[i].length
          ? sols[i].map((s, j) => h("div", { class: "p-sol" },
              h("div", { class: "p-sol-label" }, sols[i].length > 1 ? `Solution ${j + 1}` : "Solution"),
              s.text ? h("div", { class: "p-text" }, renderRich(s.text)) : null,
              imgs(s.imageIds)))
          : h("div", { class: "p-sol" }, h("div", { class: "p-sol-label" }, "No solution yet")))
        : null,
      )),
    );

    await Promise.all([...area.querySelectorAll("img")].map((im) => im.decode().catch(() => {})));
    const oldTitle = document.title;
    document.title = title; // becomes the default PDF file name
    window.print();         // choose "Save as PDF" as the printer
    document.title = oldTitle;
  } catch (err) { fail(err); }
  btn.disabled = false;
  btn.textContent = "⬇ Export PDF";
});

/* ───────────────────────── backup / restore ───────────────────────── */

function encode(v) {
  if (v instanceof Timestamp) return { __ts: v.toMillis() };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
  return v;
}

function decode(v) {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === "object") {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === "__ts") return Timestamp.fromMillis(v.__ts);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
  }
  return v;
}

$("backup-btn").addEventListener("click", async () => {
  closeMenu();
  toast("Preparing backup…", 60000);
  try {
    const docs = [];
    const grab = async (ref) => {
      const s = await getDocs(ref);
      s.docs.forEach((d) => docs.push({ path: d.ref.path, data: encode(d.data()) }));
      return s;
    };
    const [, qs] = await Promise.all([grab(collection(db, "meta")), grab(collection(db, "questions"))]);
    await Promise.all([
      ...qs.docs.map((q) => grab(collection(q.ref, "solutions"))),
      grab(collection(db, "trash")),
      grab(collection(db, "images")),
    ]);
    const blob = new Blob([JSON.stringify({ app: "iq-drive", version: 1, exportedAt: new Date().toISOString(), docs })],
      { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `iq-drive-backup-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    toast(`Backup downloaded (${qs.size} questions, ${docs.length} items)`, 4000);
  } catch (err) { fail(err); }
});

$("restore-btn").addEventListener("click", () => { closeMenu(); $("restore-file").click(); });

$("restore-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const json = JSON.parse(await file.text());
    if (json.app !== "iq-drive" || !Array.isArray(json.docs)) throw new Error("This is not an IQ Drive backup file.");
    const nq = json.docs.filter((d) => /^questions\/[^/]+$/.test(d.path)).length;
    if (!confirm(`Restore this backup from ${json.exportedAt?.slice(0, 10) || "?"}?\n\n` +
      `${nq} questions, ${json.docs.length} items in total.\n` +
      `Items that also exist now are overwritten with the backup version. Nothing else is deleted.`)) return;

    toast("Restoring…", 120000);
    let b = writeBatch(db), ops = 0, size = 0;
    for (const d of json.docs) {
      const len = JSON.stringify(d.data).length;
      if (ops >= 400 || size + len > 8_000_000) { await b.commit(); b = writeBatch(db); ops = 0; size = 0; }
      b.set(doc(db, d.path), decode(d.data));
      ops++; size += len;
    }
    if (ops) await b.commit();
    toast(`Backup restored (${nq} questions)`, 4000);
  } catch (err) { fail(err); }
});

/* ───────────────────────── drawing pad ───────────────────────── */

const pad = {
  canvas: $("draw-canvas"),
  color: "#111827", size: 4, eraser: false,
  undo: [], drawing: false, last: null, cb: null,
};
pad.ctx = pad.canvas.getContext("2d");

const COLORS = ["#111827", "#dc2626", "#2563eb", "#16a34a", "#f59e0b", "#9333ea"];
const SIZES = [2, 4, 8, 14];

function renderDrawTools() {
  $("draw-colors").replaceChildren(...COLORS.map((col) =>
    h("button", {
      class: `swatch ${!pad.eraser && pad.color === col ? "on" : ""}`, style: `background:${col}`, title: col,
      onclick: () => { pad.color = col; pad.eraser = false; renderDrawTools(); },
    })));
  $("draw-sizes").replaceChildren(...SIZES.map((s) =>
    h("button", { class: `tool ${pad.size === s ? "on" : ""}`, title: `${s}px`, onclick: () => { pad.size = s; renderDrawTools(); } },
      h("span", { class: "size-dot", style: `width:${s + 2}px;height:${s + 2}px` }))));
  $("draw-eraser").classList.toggle("on", pad.eraser);
}

function openDrawPad(cb) {
  pad.cb = cb;
  pad.undo = [];
  pad.ctx.clearRect(0, 0, pad.canvas.width, pad.canvas.height);
  renderDrawTools();
  openModal("draw-modal");
}

function closeDrawPad() { closeModal("draw-modal"); pad.cb = null; }

function padPos(e) {
  const r = pad.canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (pad.canvas.width / r.width), y: (e.clientY - r.top) * (pad.canvas.height / r.height) };
}

function stroke(from, to) {
  const ctx = pad.ctx;
  ctx.globalCompositeOperation = pad.eraser ? "destination-out" : "source-over";
  ctx.strokeStyle = pad.color;
  ctx.lineWidth = pad.eraser ? pad.size * 4 : pad.size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x + 0.01, to.y);
  ctx.stroke();
}

pad.canvas.addEventListener("pointerdown", (e) => {
  pad.canvas.setPointerCapture(e.pointerId);
  pad.undo.push(pad.ctx.getImageData(0, 0, pad.canvas.width, pad.canvas.height));
  if (pad.undo.length > 40) pad.undo.shift();
  pad.drawing = true;
  pad.last = padPos(e);
  stroke(pad.last, pad.last);
});
pad.canvas.addEventListener("pointermove", (e) => {
  if (!pad.drawing) return;
  const p = padPos(e);
  stroke(pad.last, p);
  pad.last = p;
});
const endStroke = () => { pad.drawing = false; };
pad.canvas.addEventListener("pointerup", endStroke);
pad.canvas.addEventListener("pointercancel", endStroke);

function padUndo() {
  const snap = pad.undo.pop();
  if (snap) pad.ctx.putImageData(snap, 0, 0);
}

$("draw-eraser").addEventListener("click", () => { pad.eraser = !pad.eraser; renderDrawTools(); });
$("draw-grid").addEventListener("click", (e) => {
  e.currentTarget.classList.toggle("on", document.querySelector(".canvas-wrap").classList.toggle("grid"));
});
$("draw-undo").addEventListener("click", padUndo);
$("draw-clear").addEventListener("click", () => {
  pad.undo.push(pad.ctx.getImageData(0, 0, pad.canvas.width, pad.canvas.height));
  pad.ctx.clearRect(0, 0, pad.canvas.width, pad.canvas.height);
});
$("draw-cancel").addEventListener("click", closeDrawPad);
$("draw-cancel-x").addEventListener("click", closeDrawPad);

$("draw-done").addEventListener("click", () => {
  // crop to what was actually drawn (+ padding) so images stay small
  const { width: W, height: H } = pad.canvas;
  const px = pad.ctx.getImageData(0, 0, W, H).data;
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (px[(y * W + x) * 4 + 3] > 0) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) { closeDrawPad(); return; } // nothing drawn
  const P = 20;
  minX = Math.max(0, minX - P); minY = Math.max(0, minY - P);
  maxX = Math.min(W - 1, maxX + P); maxY = Math.min(H - 1, maxY + P);
  const data = compressImage(pad.canvas, minX, minY, maxX - minX + 1, maxY - minY + 1, true);
  const cb = pad.cb;
  closeDrawPad();
  cb?.(data);
});

/* ───────────────────────── modals, menu, lightbox, keyboard ───────────────────────── */

const isOpen = (id) => !$(id).classList.contains("hidden");
function openModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }
document.querySelectorAll("[data-close]").forEach((b) =>
  b.addEventListener("click", () => closeModal(b.dataset.close)));

function closeMenu() { $("menu").classList.add("hidden"); }
$("menu-btn").addEventListener("click", (e) => { e.stopPropagation(); $("menu").classList.toggle("hidden"); });
document.addEventListener("click", (e) => { if (!e.target.closest(".menu-wrap")) closeMenu(); });
$("logout-btn").addEventListener("click", () => { closeMenu(); signOut(auth); });

function openLightbox(src) {
  if (!src) return;
  $("lightbox-img").src = src;
  openModal("lightbox");
}
$("lightbox").addEventListener("click", () => closeModal("lightbox"));

document.addEventListener("keydown", (e) => {
  const drawOpen = isOpen("draw-modal");
  if (drawOpen && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); padUndo(); return; }
  if (e.key !== "Escape") return;
  // close the top-most layer only
  if (isOpen("lightbox")) closeModal("lightbox");
  else if (drawOpen) closeDrawPad();
  else if (isOpen("bin-modal")) closeModal("bin-modal");
  else if (isOpen("practice-modal")) closeModal("practice-modal");
  else if (isOpen("q-modal")) closeModal("q-modal");
  else closeMenu();
});
