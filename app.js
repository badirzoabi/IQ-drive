import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, addDoc, getDoc, getDocs, setDoc, updateDoc,
  onSnapshot, query, orderBy, serverTimestamp, arrayUnion, increment, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, LOGIN_DOMAIN } from "./firebase-config.js";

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
const PAGE = 25;                 // questions rendered per "page" while scrolling
const MAX_IMG_CHARS = 700_000;   // keep each image well under Firestore's 1 MiB doc limit

/* ───────────────────────── firebase ───────────────────────── */

const configured = !String(firebaseConfig.apiKey).includes("PASTE");
const app = configured ? initializeApp(firebaseConfig) : null;
const auth = configured ? getAuth(app) : null;
const db = configured ? getFirestore(app) : null;
const tagsRef = () => doc(db, "meta", "tags");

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

function toast(msg, ms = 2500) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), ms);
}

const millis = (ts) => (ts?.toMillis ? ts.toMillis() : Date.now());
const fmtDate = (ts) =>
  new Date(millis(ts)).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

const myName = () => $("my-name").value.trim();

function searchWords() {
  return state.f.text.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Text node(s) with search words wrapped in <mark>. */
function highlighted(text, words) {
  if (!words.length || !text) return document.createTextNode(text || "");
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${esc.join("|")})`, "gi");
  const frag = document.createDocumentFragment();
  text.split(re).forEach((part, i) => frag.append(i % 2 ? h("mark", {}, part) : part));
  return frag;
}

const ciIncludes = (list, v) => list.some((x) => x.toLowerCase() === v.toLowerCase());

/* ───────────────────────── state ───────────────────────── */

const state = {
  questions: [],
  roles: [],
  companies: [],
  f: { text: "", roles: new Set(), companies: new Set(), levels: new Set(), unanswered: false, sort: "new" },
  shown: PAGE,
  selected: new Set(JSON.parse(localStorage.getItem("iq-selected") || "[]")),
};
const LEVELS = [1, 2, 3, 4, 5];
const LEVEL_NAMES = { 1: "Easy", 2: "Medium-easy", 3: "Medium", 4: "Hard", 5: "Very hard" };
const levelTag = (d) => h("span", { class: `tag level lv${d}`, title: LEVEL_NAMES[d] }, `Level ${d}/5`);
const cards = new Map(); // questionId -> card handle
let dataUnsubs = [];

/* ───────────────────────── auth ───────────────────────── */

$("my-name").value = localStorage.getItem("iq-name") || "";
$("my-name").addEventListener("input", () => localStorage.setItem("iq-name", myName()));

if (!configured) {
  $("login-view").classList.remove("hidden");
  $("login-error").textContent = "Firebase is not configured yet: fill in firebase-config.js (see README).";
} else {
  onAuthStateChanged(auth, (user) => {
    if (user) {
      $("login-view").classList.add("hidden");
      $("app-view").classList.remove("hidden");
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

$("logout-btn").addEventListener("click", () => signOut(auth));

/* ───────────────────────── live data ───────────────────────── */

function startData() {
  stopData();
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
    state.questions = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
    renderFilterChips();
    renderFeed();
  }, onDataError));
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

function renderFilterChips() {
  renderChipRow($("role-filters"), "roles", state.f.roles);
  renderChipRow($("company-filters"), "companies", state.f.companies);

  const lv = state.f.levels;
  $("level-filters").replaceChildren(...LEVELS.map((d) => {
    const n = state.questions.filter((q) => q.difficulty === d).length;
    return h("button", {
      class: `chip level lv${d} ${lv.has(d) ? "on" : ""}`, title: LEVEL_NAMES[d],
      onclick: () => {
        lv.has(d) ? lv.delete(d) : lv.add(d);
        state.shown = PAGE;
        renderFilterChips();
        renderFeed();
      },
    }, `${d} · ${LEVEL_NAMES[d]}`, n ? h("span", { class: "chip-n" }, ` ${n}`) : null);
  }));
}

function renderChipRow(container, kind, selected) {
  const counts = {};
  state.questions.forEach((q) => (q[kind] || []).forEach((t) => (counts[t] = (counts[t] || 0) + 1)));
  container.replaceChildren(...allTags(kind).map((t) =>
    h("button", {
      class: `chip ${kind === "companies" ? "company" : ""} ${selected.has(t) ? "on" : ""}`,
      onclick: () => {
        selected.has(t) ? selected.delete(t) : selected.add(t);
        state.shown = PAGE;
        renderFilterChips();
        renderFeed();
      },
    }, t, counts[t] ? h("span", { class: "chip-n" }, ` ${counts[t]}`) : null)
  ));
}

let searchTimer;
$("search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.f.text = e.target.value.trim(); state.shown = PAGE; renderFeed(); }, 150);
});
$("sort").addEventListener("change", (e) => { state.f.sort = e.target.value; renderFeed(); });
$("unanswered").addEventListener("change", (e) => { state.f.unanswered = e.target.checked; state.shown = PAGE; renderFeed(); });
$("clear-filters").addEventListener("click", () => {
  state.f.roles.clear(); state.f.companies.clear(); state.f.levels.clear(); state.f.text = ""; state.f.unanswered = false;
  $("search").value = ""; $("unanswered").checked = false;
  state.shown = PAGE;
  renderFilterChips(); renderFeed();
});

function matches(q) {
  const f = state.f;
  if (f.roles.size && !(q.roles || []).some((r) => f.roles.has(r))) return false;
  if (f.companies.size && !(q.companies || []).some((c) => f.companies.has(c))) return false;
  if (f.levels.size && !f.levels.has(q.difficulty)) return false;
  if (f.unanswered && (q.solutionCount || 0) > 0) return false;
  const words = searchWords();
  if (words.length) {
    const hay = [q.text, q.author, ...(q.roles || []), ...(q.companies || [])].join(" ").toLowerCase();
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
  const filtering = state.f.roles.size || state.f.companies.size || state.f.levels.size || state.f.text || state.f.unanswered;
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
  const el = h("article", { class: "card" },
    h("label", { class: "card-select" }, sel),
    h("div", { class: "card-main" }, body, h("div", { class: "sol-toggle" }, toggle), panel));
  const c = { qid, el, body, toggle, panel, sel, open: false, unsub: null, sig: "" };
  sel.addEventListener("change", () => setSelected(qid, sel.checked));
  toggle.addEventListener("click", () => toggleSolutions(c));
  cards.set(qid, c);
  return c;
}

function fillCard(c, q) {
  c.q = q;
  const words = searchWords();
  c.sel.checked = state.selected.has(q.id);
  c.el.classList.toggle("selected", c.sel.checked);
  const sig = JSON.stringify([q.text, q.roles, q.companies, q.difficulty, q.imageIds, q.author, millis(q.createdAt), words]);
  if (sig !== c.sig) {
    c.sig = sig;
    c.body.replaceChildren(
      h("div", { class: "card-meta" },
        h("span", {}, [q.author ? `${q.author} · ` : "", fmtDate(q.createdAt), q.updatedAt ? " · edited" : ""].join("")),
        h("span", { class: "card-actions" },
          h("button", { class: "link-btn", onclick: () => openQuestionModal(c.q) }, "Edit"),
          h("button", { class: "link-btn danger", onclick: () => deleteQuestion(c.q) }, "Delete"),
        ),
      ),
      q.text ? h("p", { class: "q-text" }, highlighted(q.text, words)) : null,
      renderImages(q.imageIds),
      h("div", { class: "tags" },
        q.difficulty ? levelTag(q.difficulty) : null,
        (q.roles || []).map((r) => h("span", { class: "tag" }, r)),
        (q.companies || []).map((co) => h("span", { class: "tag company" }, "🏢 " + co)),
      ),
    );
  }
  updateToggle(c);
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
  if (!c.open) { c.unsub?.(); c.unsub = null; c.panel.replaceChildren(); return; }

  const list = h("div", { class: "sol-panel" });
  const composer = makeComposer("Write a solution… (paste screenshots too)", 4);
  const publish = h("button", { class: "btn primary small" }, "Publish solution");
  publish.addEventListener("click", async () => {
    const text = composer.ta.value.trim();
    if (!text && !composer.attach.items.length) return toast("Write something or add a drawing first.");
    publish.disabled = true;
    try {
      const imageIds = await saveImages(composer.attach.items);
      const qRef = doc(db, "questions", c.qid);
      const b = writeBatch(db);
      b.set(doc(collection(qRef, "solutions")), {
        text, imageIds, author: myName(), createdAt: serverTimestamp(),
      });
      b.update(qRef, { solutionCount: increment(1) });
      await b.commit();
      composer.reset();
      toast("Solution published");
    } catch (err) { console.error(err); toast("Failed: " + err.message, 5000); }
    publish.disabled = false;
  });

  c.panel.replaceChildren(list, h("div", { class: "sol-compose" },
    composer.el, h("div", { class: "sol-compose-foot" }, publish)));

  const sq = query(collection(db, "questions", c.qid, "solutions"), orderBy("createdAt", "asc"));
  c.unsub = onSnapshot(sq, (snap) => {
    const words = searchWords();
    list.replaceChildren(...snap.docs.map((d) => renderSolution(c, d.id, d.data({ serverTimestamps: "estimate" }), words)));
    list.classList.toggle("hidden", snap.empty);
  }, onDataError);
}

function renderSolution(c, sid, s, words) {
  const box = h("div", { class: "solution" });
  const view = () => box.replaceChildren(
    h("div", { class: "card-meta" },
      h("span", {}, `${s.author ? s.author + " · " : ""}${fmtDate(s.createdAt)}${s.updatedAt ? " · edited" : ""}`),
      h("span", { class: "card-actions" },
        h("button", { class: "link-btn", onclick: edit }, "Edit"),
        h("button", { class: "link-btn danger", onclick: remove }, "Delete"),
      ),
    ),
    s.text ? h("p", { class: "q-text" }, highlighted(s.text, words)) : null,
    renderImages(s.imageIds),
  );

  function edit() {
    const composer = makeComposer("", 4);
    composer.ta.value = s.text || "";
    composer.attach.set((s.imageIds || []).map((id) => ({ id })));
    const save = h("button", { class: "btn primary small" }, "Save");
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        const imageIds = await saveImages(composer.attach.items);
        await updateDoc(doc(db, "questions", c.qid, "solutions", sid), {
          text: composer.ta.value.trim(), imageIds, updatedAt: serverTimestamp(),
        });
        await deleteImages((s.imageIds || []).filter((id) => !imageIds.includes(id)));
      } catch (err) { console.error(err); toast("Failed: " + err.message, 5000); save.disabled = false; }
    });
    box.replaceChildren(composer.el, h("div", { class: "modal-foot" },
      h("button", { class: "btn ghost small", onclick: view }, "Cancel"), save));
  }

  async function remove() {
    if (!confirm("Delete this solution?")) return;
    const b = writeBatch(db);
    b.delete(doc(db, "questions", c.qid, "solutions", sid));
    b.update(doc(db, "questions", c.qid), { solutionCount: increment(-1) });
    (s.imageIds || []).forEach((id) => b.delete(doc(db, "images", id)));
    await b.commit();
  }

  view();
  return box;
}

/* ───────────────────────── delete question ───────────────────────── */

async function deleteQuestion(q) {
  if (!confirm("Delete this question and all its solutions?")) return;
  try {
    const qRef = doc(db, "questions", q.id);
    const sols = await getDocs(collection(qRef, "solutions"));
    const refs = [qRef, ...(q.imageIds || []).map((id) => doc(db, "images", id))];
    sols.forEach((s) => {
      refs.push(s.ref);
      (s.data().imageIds || []).forEach((id) => refs.push(doc(db, "images", id)));
    });
    for (let i = 0; i < refs.length; i += 400) {
      const b = writeBatch(db);
      refs.slice(i, i + 400).forEach((r) => b.delete(r));
      await b.commit();
    }
    toast("Question deleted");
  } catch (err) { console.error(err); toast("Failed: " + err.message, 5000); }
}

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

/* ───────────────────────── composer (text + drawings/images) ───────────────────────── */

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
  const ta = h("textarea", { rows, placeholder });
  const attach = makeAttachments(ta);
  return {
    el: h("div", {}, ta, attach.el),
    ta, attach,
    reset() { ta.value = ""; attach.clear(); },
  };
}

/* ───────────────────────── add / edit question modal ───────────────────────── */

const qAttach = makeAttachments($("q-text"));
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
  $("q-text").value = q?.text || "";
  qAttach.set((q?.imageIds || []).map((id) => ({ id })));
  modalSel.roles = new Set(q?.roles || []);
  modalSel.companies = new Set(q?.companies || []);
  modalDiff = q?.difficulty || null;
  renderDiffPicker();
  $("q-error").textContent = "";
  renderModalTags();
  $("q-modal").classList.remove("hidden");
  $("q-text").focus();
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
  const text = $("q-text").value.trim();
  if (!text && !qAttach.items.length) { $("q-error").textContent = "Write the question or add a drawing."; return; }
  if (!modalSel.roles.size) { $("q-error").textContent = "Pick at least one role."; return; }

  const btn = $("q-publish");
  btn.disabled = true;
  try {
    const imageIds = await saveImages(qAttach.items);
    const data = { text, imageIds, roles: [...modalSel.roles], companies: [...modalSel.companies], difficulty: modalDiff };
    if (editing) {
      await updateDoc(doc(db, "questions", editing.id), { ...data, updatedAt: serverTimestamp() });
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

function closeModal(id) { $(id).classList.add("hidden"); }
document.querySelectorAll("[data-close]").forEach((b) =>
  b.addEventListener("click", () => closeModal(b.dataset.close)));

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
  $("draw-modal").classList.remove("hidden");
}

function closeDrawPad() { $("draw-modal").classList.add("hidden"); pad.cb = null; }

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

/* ───────────────────────── selection + PDF export ───────────────────────── */

function saveSelection() {
  localStorage.setItem("iq-selected", JSON.stringify([...state.selected]));
}

function setSelected(id, on) {
  on ? state.selected.add(id) : state.selected.delete(id);
  saveSelection();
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
  saveSelection();
  renderFeed();
});

$("sel-clear").addEventListener("click", () => {
  state.selected.clear();
  saveSelection();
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
          getDocs(query(collection(db, "questions", q.id, "solutions"), orderBy("createdAt", "asc")))
            .then((snap) => snap.docs.map((d) => d.data()))))
      : [];

    const allIds = [...qs.flatMap((q) => q.imageIds || []), ...sols.flat().flatMap((s) => s.imageIds || [])];
    await Promise.all(allIds.map(loadImage));

    const imgs = (ids) => ids?.length
      ? h("div", { class: "p-imgs" }, ids.map((id) => h("img", { src: imgData.get(id) || "" })))
      : null;

    const area = $("print-area");
    area.replaceChildren(
      h("h1", {}, title),
      h("div", { class: "p-sub" }, `${qs.length} question${qs.length === 1 ? "" : "s"} · ${new Date().toLocaleDateString()}`),
      ...qs.map((q, i) => h("div", { class: "p-q" },
        h("div", { class: "p-head" }, h("span", { class: "p-num" }, `${i + 1}.`), h("div", { class: "p-text" }, q.text || "")),
        imgs(q.imageIds),
        withTags ? h("div", { class: "p-tags" }, [
          q.difficulty ? `Level ${q.difficulty}/5` : null,
          (q.roles || []).join(", ") || null,
          (q.companies || []).length ? "Asked at: " + q.companies.join(", ") : null,
        ].filter(Boolean).join("  ·  ")) : null,
        withSol ? (sols[i].length
          ? sols[i].map((s, j) => h("div", { class: "p-sol" },
              h("div", { class: "p-sol-label" }, sols[i].length > 1 ? `Solution ${j + 1}` : "Solution"),
              s.text ? h("div", { class: "p-text" }, s.text) : null,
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
  } catch (err) {
    console.error(err);
    toast("Export failed: " + err.message, 5000);
  }
  btn.disabled = false;
  btn.textContent = "⬇ Export PDF";
});

/* ───────────────────────── lightbox + keyboard ───────────────────────── */

function openLightbox(src) {
  if (!src) return;
  $("lightbox-img").src = src;
  $("lightbox").classList.remove("hidden");
}
$("lightbox").addEventListener("click", () => $("lightbox").classList.add("hidden"));

document.addEventListener("keydown", (e) => {
  const drawOpen = !$("draw-modal").classList.contains("hidden");
  if (drawOpen && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); padUndo(); return; }
  if (e.key !== "Escape") return;
  if (!$("lightbox").classList.contains("hidden")) $("lightbox").classList.add("hidden");
  else if (drawOpen) closeDrawPad();
  else if (!$("q-modal").classList.contains("hidden")) closeModal("q-modal");
});
