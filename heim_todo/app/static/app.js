// Heim-To-do Oberfläche: ohne Framework, ohne Build-Schritt.
// Alle Pfade sind relativ, damit es unter dem Ingress-Pfad von Home Assistant läuft.
(function () {
  "use strict";

  const AREA = { haushalt: "Haushalt", privat: "Privat", arbeit: "Arbeit" };
  const REPEAT = { daily: "täglich", weekly: "wöchentlich", monthly: "monatlich" };
  const WEEKDAYS = ["sonntag", "montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag"];
  const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

  const state = {
    me: null,
    users: [],
    tasks: [],
    ctx: load("ctx") || "alles",
    expanded: null, // id der Aufgabe, die gerade aufgeklappt bearbeitet wird
    flush: null,    // speichert ausstehende Änderungen der offenen Aufgabe
    justSaved: null,
    dragging: false,
  };
  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------- kleine Hilfen

  function load(key) { try { return localStorage.getItem("heimtodo." + key); } catch (e) { return null; } }
  function save(key, v) { try { localStorage.setItem("heimtodo." + key, v); } catch (e) { /* egal */ } }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "class") node.className = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function iso(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function addDays(n) { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); }
  function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }

  async function api(path, opts) {
    const res = await fetch("api/" + path, {
      method: (opts && opts.method) || "GET",
      headers: { "Content-Type": "application/json" },
      body: opts && opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Fehler " + res.status);
    return data;
  }

  function userName(id) {
    if (id === "alle") return "alle";
    const u = state.users.find((x) => x.id === id);
    return u ? u.name : "?";
  }
  function initials(id) {
    if (id === "alle") return "alle";
    return userName(id).split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
  }

  // ---------- Schnelleingabe verstehen

  function defaultArea() {
    return state.ctx === "arbeit" ? "arbeit" : state.ctx === "privat" ? "privat" : "haushalt";
  }

  function parse(text) {
    let t = " " + text + " ";
    let area = defaultArea();
    let owner = state.me && state.me.id;
    let due = addDays(0);
    let repeat = "";

    t = t.replace(/\s#(arbeit|privat|haushalt)\b/i, (_, a) => { area = a.toLowerCase(); return " "; });
    t = t.replace(/\s@(\S+)/, (_, n) => {
      const name = n.toLowerCase();
      if (name === "alle" || name === "beide") { owner = "alle"; return " "; }
      const u = state.users.find((x) => x.name.toLowerCase().split(/\s+/)[0] === name || x.name.toLowerCase() === name);
      if (u) { owner = u.id; return " "; }
      return " @" + n;
    });
    t = t.replace(/\s(heute|übermorgen|morgen|irgendwann|später)\b/i, (_, w) => {
      w = w.toLowerCase();
      due = w === "heute" ? addDays(0) : w === "morgen" ? addDays(1) : w === "übermorgen" ? addDays(2) : "";
      return " ";
    });
    t = t.replace(/\s(?:am\s)?(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i, (_, w) => {
      const target = WEEKDAYS.indexOf(w.toLowerCase());
      let diff = (target - new Date().getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      due = addDays(diff);
      return " ";
    });
    t = t.replace(/\s(täglich|jeden tag|wöchentlich|jede woche|monatlich|jeden monat)\b/i, (_, w) => {
      w = w.toLowerCase();
      repeat = w.startsWith("tägl") || w === "jeden tag" ? "daily" : w.startsWith("wöch") || w === "jede woche" ? "weekly" : "monthly";
      return " ";
    });
    let remind = null;
    t = t.replace(/\s(?:um\s+([01]?\d|2[0-3])(?:[:.]([0-5]\d))?(?:\s?uhr)?|([01]?\d|2[0-3])(?:[:.]([0-5]\d))?\s?uhr)(?=\s)/i, (_, h1, m1, h2, m2) => {
      remind = String(h1 || h2).padStart(2, "0") + ":" + (m1 || m2 || "00");
      return " ";
    });
    if (area !== "haushalt") owner = state.me && state.me.id;
    return { title: t.replace(/\s+/g, " ").trim(), area, owner, due: due || null, repeat: repeat || null, remind_at: remind, notes: "" };
  }

  function describeDue(due) {
    if (!due) return "ohne Datum";
    const d = daysBetween(addDays(0), due);
    if (d === 0) return "heute";
    if (d === 1) return "morgen";
    if (d === 2) return "übermorgen";
    if (d < 0) return d === -1 ? "seit gestern" : "seit " + -d + " Tagen";
    const date = new Date(due + "T12:00");
    const wd = WEEKDAYS[date.getDay()].replace(/^./, (c) => c.toUpperCase());
    return d < 7 ? wd : wd + ", " + date.getDate() + ". " + MONTHS[date.getMonth()];
  }

  // ---------- Felder für Details (beim Anlegen und beim Bearbeiten dieselben)

  function detailFields(values, onUserChange) {
    const ownerOptions = [el("option", { value: "alle" }, "alle"), ...state.users.map((u) => el("option", { value: u.id }, u.name))];
    const area = el("select", { name: "area" }, Object.entries(AREA).map(([k, v]) => el("option", { value: k }, v)));
    const owner = el("select", { name: "owner" }, ownerOptions);
    const due = el("input", { name: "due", type: "date" });
    const remind = el("input", { name: "remind_at", type: "time" });
    const repeat = el("select", { name: "repeat" },
      el("option", { value: "" }, "nie"), Object.entries(REPEAT).map(([k, v]) => el("option", { value: k }, v)));
    const notes = el("textarea", { name: "notes", rows: "2", placeholder: "Notiz" });

    const chip = (label, value) => el("button", {
      type: "button", class: "chip", "data-due": value,
      onclick: () => { due.value = value; sync(); changed("due"); },
    }, label);
    const chips = el("div", { class: "chips" }, chip("Heute", addDays(0)), chip("Morgen", addDays(1)), chip("Ohne", ""));

    function sync() {
      owner.disabled = area.value !== "haushalt";
      if (owner.disabled) owner.value = state.me ? state.me.id : owner.value;
      chips.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.due === due.value)));
    }
    function changed(field) { if (onUserChange) onUserChange(field); }
    area.addEventListener("change", () => { sync(); changed("area"); });
    owner.addEventListener("change", () => changed("owner"));
    due.addEventListener("change", () => { sync(); changed("due"); });
    remind.addEventListener("change", () => changed("remind_at"));
    repeat.addEventListener("change", () => changed("repeat"));
    notes.addEventListener("input", () => changed("notes"));

    function set(v, only) {
      const want = (k) => !only || only.has(k);
      if (want("area")) area.value = v.area;
      if (want("owner")) owner.value = v.owner || "alle";
      if (want("due")) due.value = v.due || "";
      if (want("remind_at")) remind.value = v.remind_at || "";
      if (want("repeat")) repeat.value = v.repeat || "";
      if (want("notes")) notes.value = v.notes || "";
      sync();
    }
    function read() {
      return {
        area: area.value,
        owner: area.value === "haushalt" ? owner.value : state.me && state.me.id,
        due: due.value || null,
        remind_at: remind.value || null,
        repeat: repeat.value || null,
        notes: notes.value,
      };
    }
    set(values);

    const label = (text, ctrl) => el("label", null, el("span", null, text), ctrl);
    const node = el("div", { class: "fields" },
      el("div", { class: "row" }, label("Bereich", area), label("Person", owner)),
      el("div", { class: "row" }, label("Fällig", due), label("Erinnern um", remind)),
      chips,
      el("div", { class: "row" }, label("Wiederholen", repeat), el("span", { class: "row-fill" })),
      label("Notiz", notes));
    return { node, set, read };
  }

  // ---------- Sichtbarkeit, Reihenfolge, Gruppen

  function inContext(t) {
    if (state.ctx === "alles") return true;
    if (state.ctx === "arbeit") return t.area === "arbeit";
    return t.area !== "arbeit";
  }

  // Eigene Reihenfolge: sort aus Drag-and-drop, sonst die Reihenfolge des Anlegens
  function key(t) { return t.sort != null ? t.sort : t.id; }
  const byKey = (a, b) => key(a) - key(b);
  const byDueKey = (a, b) => (a.due || "9999").localeCompare(b.due || "9999") || byKey(a, b);

  const SECTIONS = [
    { id: "today", title: "Heute" },
    { id: "tomorrow", title: "Morgen", collapsible: true, openByDefault: true },
    { id: "week", title: "Diese Woche", collapsible: true },
    { id: "later", title: "Später", collapsible: true },
  ];

  function sectionOf(t) {
    const today = addDays(0), tomorrow = addDays(1), weekEnd = addDays(7);
    if (t.due && t.due <= today) return "today";
    if (t.due === tomorrow) return "tomorrow";
    if (t.due && t.due <= weekEnd) return "week";
    return "later";
  }

  function groups() {
    const today = addDays(0);
    const list = state.tasks.filter(inContext);
    const open = list.filter((t) => !t.done_at);
    const doneToday = list.filter((t) => t.done_at && t.done_at.slice(0, 10) === today && t.due && t.due <= today);
    const g = { today: [], tomorrow: [], week: [], later: [] };
    for (const t of open) g[sectionOf(t)].push(t);
    g.today.sort(byKey);
    g.tomorrow.sort(byKey);
    g.week.sort(byDueKey);
    g.later.sort(byDueKey);
    g.today = g.today.concat(doneToday.sort(byKey));
    return g;
  }

  // ---------- Darstellung

  function renderHeader() {
    const now = new Date();
    document.getElementById("weekday").textContent = WEEKDAYS[now.getDay()];
    document.getElementById("day").textContent = now.getDate() + ". " + MONTHS[now.getMonth()];
    document.getElementById("me").textContent = state.me ? state.me.name : "";
    document.querySelectorAll(".ctx button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.ctx === state.ctx)));
  }

  function moveTarget(t) {
    // Heute fällige (und überfällige): auf morgen. Alles Spätere: auf heute.
    return t.due && t.due <= addDays(0)
      ? { due: addDays(1), label: "Morgen", cls: "down", done: "Auf morgen verschoben" }
      : { due: addDays(0), label: "Heute", cls: "up", done: "Auf heute geholt" };
  }

  function taskRow(t) {
    const done = !!t.done_at;
    const late = !done && t.due && t.due < addDays(0);
    const when = describeDue(t.due) + (t.remind_at && t.due ? " um " + t.remind_at : "");
    const meta = [late ? el("span", { class: "late" }, "überfällig " + describeDue(t.due)) : el("span", { class: t.remind_at && t.due ? "has-time" : null }, when), AREA[t.area]];
    if (t.repeat) meta.push(REPEAT[t.repeat]);
    if (t.source) meta.push(t.source);
    const metaNodes = meta.flatMap((m, i) => (i ? [" · ", m] : [m]));
    const open = state.expanded === t.id;
    const mv = moveTarget(t);

    const li = el("li", { class: "task" + (done ? " done" : "") + (open ? " open" : ""), "data-id": t.id },
      done || open ? null : el("div", { class: "swipe-bg", "aria-hidden": "true" },
        el("span", { class: "sw-done" }, "Erledigt"), el("span", { class: "sw-move" }, mv.label)),
      el("div", { class: "line" },
        done || open ? el("span", { class: "grip-space" }) : el("span", { class: "grip", title: "Ziehen zum Verschieben", "aria-hidden": "true" }),
        el("button", { class: "check", type: "button", "aria-label": done ? "Wieder öffnen" : "Erledigt", onclick: (ev) => completeClick(t, ev) }, el("span")),
        el("button", { class: "body", type: "button", "aria-expanded": String(open), onclick: (ev) => { if (!suppressClick(ev)) expand(open ? null : t.id); } },
          el("span", { class: "title" }, t.title),
          el("span", { class: "meta" }, metaNodes),
          t.notes && !open ? el("span", { class: "note" }, t.notes.split("\n")[0]) : null),
        !done && !open
          ? el("button", { class: "pull " + mv.cls, type: "button", "aria-label": mv.done, onclick: () => moveTo(t, { due: mv.due }, mv.done) }, mv.label)
          : null,
        el("span", { class: "who", title: t.area === "haushalt" ? userName(t.owner) : null }, t.area === "haushalt" ? initials(t.owner) : "")));
    if (open) li.append(editor(t));
    return li;
  }

  // Positionen merken und nach dem Neuaufbau weich nachziehen (FLIP)
  function positions() {
    const m = new Map();
    document.querySelectorAll("#lists .task[data-id]").forEach((n) => m.set(n.dataset.id, n.getBoundingClientRect().top));
    return m;
  }
  function animateFrom(before) {
    if (reduceMotion || !before.size) return;
    document.querySelectorAll("#lists .task[data-id]").forEach((n) => {
      const old = before.get(n.dataset.id);
      if (old == null) {
        n.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "ease-out" });
        return;
      }
      const dy = old - n.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) n.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" });
    });
  }

  function render() {
    if (state.dragging) return;
    const before = positions();
    renderHeader();
    const g = groups();
    const main = document.getElementById("lists");
    const doneCount = g.today.filter((t) => t.done_at).length;
    document.getElementById("progress").textContent = g.today.length ? doneCount + " / " + g.today.length + " erledigt" : "";

    const sections = SECTIONS.map((sec) => {
      const items = g[sec.id];
      const list = el("ul", { "data-section": sec.id }, items.map(taskRow));
      const head = [sec.title, el("span", { class: "count" }, items.length)];
      if (!sec.collapsible) {
        return el("section", { "data-section": sec.id }, el("h2", { class: "sec-head" }, head), list,
          items.length ? null : el("p", { class: "empty" }, "Für heute ist nichts offen."));
      }
      const stored = load("open." + sec.id);
      const hasOpen = items.some((t) => t.id === state.expanded);
      const d = el("details", {
        "data-section": sec.id, class: items.length ? null : "empty-section",
        open: hasOpen || stored === "1" || (sec.openByDefault && stored == null),
      }, el("summary", { class: "sec-head" }, head), list);
      d.addEventListener("toggle", () => { if (!state.dragging) save("open." + sec.id, d.open ? "1" : "0"); });
      return d;
    });
    main.replaceChildren(...sections);
    animateFrom(before);
    addForm.refresh();
  }

  // ---------- Hinweis mit Rückgängig

  const toast = (function () {
    const box = el("div", { class: "toast", role: "status", hidden: true });
    document.getElementById("add").append(box);
    let timer = null;
    function hide() { box.hidden = true; clearTimeout(timer); }
    function show(text, undo) {
      clearTimeout(timer);
      box.replaceChildren(...[el("span", null, text),
        undo ? el("button", { type: "button", onclick: async () => { hide(); await undo(); } }, "Rückgängig") : null].filter(Boolean));
      box.hidden = false;
      if (!reduceMotion) box.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "ease-out" });
      timer = setTimeout(hide, undo ? 5000 : 3500);
    }
    return { show, hide };
  })();

  // ---------- Aktionen (sofort sichtbar, Server im Hintergrund)

  async function mutate(t, changes) {
    const before = {};
    for (const k of Object.keys(changes)) before[k] = t[k];
    Object.assign(t, changes);
    render();
    const body = { ...changes };
    if ("done_at" in body) { body.done = !!body.done_at; delete body.done_at; }
    try {
      const r = await api("tasks/" + t.id, { method: "PATCH", body });
      Object.assign(t, r.task);
      if (r.created) refresh(); // Wiederholung: nächste Aufgabe wurde angelegt
      return { before, created: r.created };
    } catch (e) {
      Object.assign(t, before);
      render();
      toast.show("Nicht gespeichert: " + e.message);
      return null;
    }
  }

  async function moveTo(t, changes, label) {
    const res = await mutate(t, changes);
    if (res) toast.show(label, () => mutate(t, res.before));
  }

  function completeClick(t, ev) {
    const row = ev.currentTarget.closest(".task");
    if (!t.done_at && row && !reduceMotion) {
      row.classList.add("checking");
      setTimeout(() => complete(t), 260);
    } else {
      complete(t);
    }
  }

  async function complete(t) {
    const wasDone = !!t.done_at;
    const res = await mutate(t, { done_at: wasDone ? null : new Date().toISOString() });
    if (!res || wasDone) return;
    if (navigator.vibrate) navigator.vibrate(8);
    toast.show("Erledigt: " + t.title, async () => {
      if (res.created) await api("tasks/" + res.created, { method: "DELETE" }).catch(() => {});
      await mutate(t, { done_at: null });
      if (res.created) refresh();
    });
  }

  async function removeTask(t) {
    state.flush = null;
    state.expanded = null;
    state.tasks = state.tasks.filter((x) => x.id !== t.id);
    render();
    try {
      await api("tasks/" + t.id, { method: "DELETE" });
    } catch (e) {
      toast.show("Nicht gelöscht: " + e.message);
      refresh();
      return;
    }
    toast.show("Gelöscht: " + t.title, async () => {
      const copy = { title: t.title, notes: t.notes, area: t.area, owner: t.owner, due: t.due, repeat: t.repeat, remind_at: t.remind_at, sort: key(t) };
      try { await api("tasks", { method: "POST", body: copy }); } catch (e) { toast.show(e.message); }
      refresh();
    });
  }

  // ---------- Aufgeklappte Aufgabe: jede Änderung wird sofort gespeichert

  function editor(t) {
    const title = el("input", { name: "title", value: t.title, required: true, "aria-label": "Titel", enterkeyhint: "done" });
    const error = el("p", { class: "error", role: "alert" });
    const status = el("span", { class: "status", "aria-live": "polite" }, state.justSaved === t.id ? "Gespeichert" : "");
    state.justSaved = null;
    let timer = null;
    let queue = Promise.resolve();

    function persist(rerender) {
      clearTimeout(timer);
      timer = null;
      const body = { title: title.value.trim() || t.title, ...fields.read() };
      status.textContent = "Speichert …";
      queue = queue.then(async () => {
        try {
          const r = await api("tasks/" + t.id, { method: "PATCH", body });
          Object.assign(t, r.task);
          error.textContent = "";
          if (rerender && state.expanded === t.id) {
            state.justSaved = t.id;
            render();
          } else {
            status.textContent = "Gespeichert";
            const row = form.closest(".task");
            if (row) row.querySelector(".line .title").textContent = r.task.title;
          }
        } catch (e) {
          status.textContent = "";
          error.textContent = "Nicht gespeichert: " + e.message;
        }
      });
      return queue;
    }
    function persistSoon() {
      status.textContent = "";
      clearTimeout(timer);
      timer = setTimeout(() => persist(false), 700);
    }

    const fields = detailFields(t, (field) => (field === "notes" ? persistSoon() : persist(true)));
    title.addEventListener("input", persistSoon);
    title.addEventListener("blur", () => { if (timer) persist(false); });
    fields.node.querySelector("textarea").addEventListener("blur", () => { if (timer) persist(false); });
    state.flush = () => (timer ? persist(false) : queue);

    const form = el("form", { class: "editor" },
      el("label", null, el("span", null, "Titel"), title),
      fields.node, error,
      el("div", { class: "actions" },
        el("button", { type: "button", class: "danger", onclick: () => removeTask(t) }, "Löschen"),
        el("span", { class: "spacer" }),
        status,
        el("button", { type: "button", class: "primary", onclick: () => expand(null) }, "Fertig")));
    form.addEventListener("submit", (ev) => { ev.preventDefault(); expand(null); });
    return form;
  }

  async function expand(id) {
    if (state.flush) {
      const flush = state.flush;
      state.flush = null;
      await flush();
    }
    const closing = id == null && state.expanded != null;
    state.expanded = id;
    if (closing) await refresh(); else render();
    if (id != null) {
      const row = document.querySelector(".task.open");
      if (row) row.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
    }
  }

  // ---------- Gesten: Ziehen zum Sortieren, Wischen zum Erledigen/Verschieben

  let clickBlockedUntil = 0;
  function suppressClick(ev) {
    if (Date.now() < clickBlockedUntil) { ev.preventDefault(); return true; }
    return false;
  }

  const gestures = (function () {
    const main = document.getElementById("lists");
    let g = null; // aktuelle Geste

    function taskById(id) { return state.tasks.find((t) => String(t.id) === String(id)); }

    main.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || g) return;
      const row = ev.target.closest(".task[data-id]");
      if (!row || row.classList.contains("open") || row.classList.contains("done")) return;
      const onGrip = !!ev.target.closest(".grip");
      const onControl = !!ev.target.closest(".check, .pull");
      if (onControl && !onGrip) return;
      g = {
        row, id: row.dataset.id, pointerId: ev.pointerId, type: ev.pointerType,
        x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY,
        mode: onGrip ? "drag" : "pending",
      };
      if (onGrip) { ev.preventDefault(); startDrag(); }
    });

    window.addEventListener("pointermove", (ev) => {
      if (!g || ev.pointerId !== g.pointerId) return;
      g.x = ev.clientX; g.y = ev.clientY;
      const dx = g.x - g.x0, dy = g.y - g.y0;
      if (g.mode === "pending") {
        if (Math.hypot(dx, dy) < 8) return;
        if (g.type === "mouse") startDrag();
        else if (Math.abs(dx) > Math.abs(dy)) startSwipe();
        else { g = null; return; } // senkrecht mit dem Finger: normal scrollen
      }
      if (g.mode === "drag") moveDrag();
      else if (g.mode === "swipe") moveSwipe(dx);
    });

    window.addEventListener("pointerup", (ev) => { if (g && ev.pointerId === g.pointerId) finish(false); });
    window.addEventListener("pointercancel", (ev) => { if (g && ev.pointerId === g.pointerId) finish(true); });
    window.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && g && g.mode === "drag") finish(true); });
    // Während des Ziehens darf die Seite nicht mitscrollen (iOS)
    document.addEventListener("touchmove", (ev) => { if (g && (g.mode === "drag" || g.mode === "swipe")) ev.preventDefault(); }, { passive: false });

    function finish(cancel) {
      const cur = g;
      g = null;
      if (!cur) return;
      if (cur.mode === "drag") endDrag(cur, cancel);
      else if (cur.mode === "swipe") endSwipe(cur, cancel);
    }

    // --- Wischen
    function startSwipe() {
      g.mode = "swipe";
      g.line = g.row.querySelector(".line");
      g.row.classList.add("swiping");
      g.line.style.transition = "none";
    }
    function moveSwipe(dx) {
      const w = g.row.offsetWidth;
      const x = Math.max(-w * 0.6, Math.min(w * 0.6, dx));
      g.line.style.transform = `translateX(${x}px)`;
      g.row.classList.toggle("sw-right", x > 0);
      g.row.classList.toggle("sw-left", x < 0);
      const armed = Math.abs(x) > 80;
      if (armed !== g.armed && armed && navigator.vibrate) navigator.vibrate(6);
      g.armed = armed;
      g.row.classList.toggle("armed", armed);
    }
    function endSwipe(cur, cancel) {
      clickBlockedUntil = Date.now() + 350;
      const dx = cur.x - cur.x0;
      const t = taskById(cur.id);
      const done = !cancel && t && Math.abs(dx) > 80;
      cur.line.style.transition = "";
      if (done) {
        const w = cur.row.offsetWidth;
        cur.line.style.transform = `translateX(${dx > 0 ? w : -w}px)`;
        setTimeout(() => {
          if (dx > 0) complete(t);
          else { const mv = moveTarget(t); moveTo(t, { due: mv.due }, mv.done); }
        }, reduceMotion ? 0 : 160);
      } else {
        cur.line.style.transform = "";
        setTimeout(() => cur.row.classList.remove("swiping", "sw-left", "sw-right", "armed"), 200);
      }
    }

    // --- Ziehen
    function startDrag() {
      g.mode = "drag";
      state.dragging = true;
      if (navigator.vibrate) navigator.vibrate(10);
      main.classList.add("dragging");
      const rect = g.row.getBoundingClientRect();
      g.offsetY = g.y0 - rect.top;
      g.ghost = g.row.cloneNode(true);
      g.ghost.classList.add("ghost");
      Object.assign(g.ghost.style, { left: rect.left + "px", top: rect.top + "px", width: rect.width + "px" });
      document.body.append(g.ghost);
      g.row.classList.add("placeholder");
      g.target = null;
      document.body.classList.add("is-dragging");
      autoScroll();
    }

    function autoScroll() {
      if (!g || g.mode !== "drag") return;
      const addTop = document.getElementById("add").getBoundingClientRect().top;
      let v = 0;
      if (g.y < 90) v = -Math.ceil((90 - g.y) / 6);
      else if (g.y > addTop - 70) v = Math.ceil((g.y - (addTop - 70)) / 6);
      if (v) { window.scrollBy(0, v); moveDrag(); }
      requestAnimationFrame(autoScroll);
    }

    // Platzhalter verschieben, die Nachbarn rutschen weich nach
    function placeAt(parent, before) {
      if (g.row.parentNode === parent && g.row.nextSibling === before) return;
      const moved = [...main.querySelectorAll(".task[data-id]:not(.placeholder)")];
      const old = new Map(moved.map((n) => [n, n.getBoundingClientRect().top]));
      parent.insertBefore(g.row, before);
      if (reduceMotion) return;
      for (const n of moved) {
        const dy = old.get(n) - n.getBoundingClientRect().top;
        if (Math.abs(dy) > 1) n.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 160, easing: "ease-out" });
      }
    }

    function moveDrag() {
      g.ghost.style.top = g.y - g.offsetY + "px";
      main.querySelectorAll(".drop-target").forEach((n) => n.classList.remove("drop-target"));
      const under = document.elementFromPoint(Math.min(Math.max(g.x, 10), window.innerWidth - 10), g.y);
      if (!under || !main.contains(under)) return;
      const container = under.closest("section[data-section], details[data-section]");
      if (!container) return;
      const section = container.dataset.section;
      const ul = container.querySelector("ul");
      const closed = container.tagName === "DETAILS" && !container.open;
      if (closed) {
        // zugeklappter Abschnitt: auf die Überschrift ziehen hängt ans Ende an
        container.classList.add("drop-target");
        g.target = { section, end: true };
        return;
      }
      g.target = { section };
      const over = under.closest(".task[data-id]");
      if (over && over !== g.row && !over.classList.contains("done")) {
        const r = over.getBoundingClientRect();
        placeAt(ul, g.y < r.top + r.height / 2 ? over : over.nextSibling);
      } else if (!over) {
        // Überschrift oder freie Fläche des Abschnitts: vor erledigte, sonst ans Ende
        const firstDone = ul.querySelector(".task.done");
        if (under.closest(".sec-head")) placeAt(ul, ul.querySelector(".task[data-id]:not(.placeholder)"));
        else if (g.row.parentNode !== ul) placeAt(ul, firstDone);
      }
    }

    function endDrag(cur, cancel) {
      clickBlockedUntil = Date.now() + 350;
      main.classList.remove("dragging");
      document.body.classList.remove("is-dragging");
      main.querySelectorAll(".drop-target").forEach((n) => n.classList.remove("drop-target"));
      const t = taskById(cur.id);
      const finishVisual = () => {
        cur.ghost.remove();
        cur.row.classList.remove("placeholder");
        state.dragging = false;
      };
      if (cancel || !t || !cur.target) { finishVisual(); render(); return; }

      const changes = dropChanges(t, cur);
      // Kärtchen landet sichtbar an seinem Platz
      const dest = cur.row.getBoundingClientRect();
      const landing = !cur.target.end && !reduceMotion
        ? cur.ghost.animate([{ top: cur.ghost.style.top }, { top: dest.top + "px" }], { duration: 140, easing: "ease-out" }).finished
        : Promise.resolve();
      landing.then(() => {
        finishVisual();
        if (!changes) { render(); return; }
        const destSection = cur.target.end ? cur.target.section : cur.row.parentNode.dataset.section;
        const label = changes.due !== undefined && changes.due !== t.due
          ? "Verschoben nach " + ((SECTIONS.find((s) => s.id === destSection) || {}).title || "")
          : "Reihenfolge geändert";
        moveTo(t, changes, label);
      });
    }

    // Neue Fälligkeit und Position aus dem Platz des Platzhalters ableiten
    function dropChanges(t, cur) {
      // Maßgeblich ist, wo der Platzhalter liegt (außer beim Ablegen auf einen zugeklappten Abschnitt)
      const section = cur.target.end ? cur.target.section : (cur.row.parentNode.dataset.section || cur.target.section);
      const g2 = groups();
      const others = g2[section].filter((x) => x.id !== t.id && !x.done_at);
      let prev = null, next = null;
      if (cur.target.end) {
        prev = others[others.length - 1] || null;
      } else {
        const ids = [...cur.row.parentNode.querySelectorAll(".task[data-id]")].map((n) => n.dataset.id);
        const i = ids.indexOf(String(t.id));
        const find = (id) => others.find((x) => String(x.id) === id) || null;
        for (let j = i - 1; j >= 0 && !prev; j--) prev = find(ids[j]);
        for (let j = i + 1; j < ids.length && !next; j++) next = find(ids[j]);
      }
      const changes = {};
      // Fälligkeit
      let due = t.due;
      if (section === "today") { if (sectionOf(t) !== "today") due = addDays(0); }
      else if (section === "tomorrow") due = addDays(1);
      else {
        const near = prev || next;
        if (near) due = near.due;
        else if (sectionOf(t) !== section) due = section === "week" ? addDays(2) : null;
      }
      if (due !== t.due) changes.due = due;
      // Reihenfolge
      let sort;
      if (prev && next) sort = (key(prev) + key(next)) / 2;
      else if (prev) sort = key(prev) + 1;
      else if (next) sort = key(next) - 1;
      if (sort !== undefined && sort !== key(t)) changes.sort = sort;
      return Object.keys(changes).length ? changes : null;
    }

    return {};
  })();

  // ---------- Neue Aufgabe: Textzeile + aufklappbare Details

  const addForm = (function () {
    const form = document.getElementById("add");
    const input = document.getElementById("add-input");
    const panel = document.getElementById("add-details");
    const toggleBtn = document.getElementById("add-toggle");
    const preview = document.getElementById("add-preview");
    let fields = null;
    let manual = new Set(); // Felder, die von Hand gesetzt wurden, gewinnen gegen Kürzel im Text

    function build() {
      fields = detailFields(parse(input.value), (field) => { manual.add(field); showPreview(); });
      panel.replaceChildren(fields.node);
    }
    function current() {
      const p = parse(input.value);
      if (!fields || panel.hidden) return p;
      const v = fields.read();
      for (const k of manual) p[k] = v[k];
      if (manual.has("area") && v.area !== "haushalt") p.owner = v.owner;
      return p;
    }
    function syncFromText() {
      if (!fields) return;
      const p = parse(input.value);
      const auto = new Set(["area", "owner", "due", "remind_at", "repeat"].filter((k) => !manual.has(k)));
      fields.set(p, auto);
    }
    function showPreview() {
      const p = current();
      const parts = [AREA[p.area]];
      if (p.area === "haushalt") parts.push(userName(p.owner));
      parts.push(describeDue(p.due) + (p.remind_at ? " um " + p.remind_at : ""));
      if (p.repeat) parts.push(REPEAT[p.repeat]);
      preview.textContent = (input.value.trim() ? "→ " : "Landet in: ") + parts.join(" · ");
      preview.hidden = !panel.hidden && !input.value.trim();
    }
    function setOpen(open) {
      panel.hidden = !open;
      toggleBtn.setAttribute("aria-expanded", String(open));
      save("details", open ? "1" : "0");
      if (open) { if (!fields) build(); syncFromText(); }
      showPreview();
    }

    toggleBtn.addEventListener("click", () => setOpen(panel.hidden));
    input.addEventListener("input", () => { syncFromText(); showPreview(); });
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const p = current();
      if (!p.title) { input.focus(); return; }
      input.value = "";
      manual = new Set();
      if (fields) fields.set(parse(""));
      showPreview();
      try {
        const created = await api("tasks", { method: "POST", body: p });
        state.tasks.push(created);
        render();
        const sec = SECTIONS.find((s) => s.id === sectionOf(created));
        if (sec && sec.id !== "today") toast.show("Angelegt unter " + sec.title);
      } catch (e) {
        input.value = p.title;
        toast.show("Nicht angelegt: " + e.message);
      }
      input.focus();
    });

    return {
      refresh() {
        // Personenliste kann sich geändert haben: Felder neu aufbauen, solange nichts von Hand gesetzt ist
        if (!panel.hidden && manual.size === 0 && document.activeElement && !panel.contains(document.activeElement)) { build(); syncFromText(); }
        showPreview();
      },
      restore() { if (load("details") === "1") setOpen(true); },
      focus() { input.focus(); },
    };
  })();

  // ---------- Erinnerungen einstellen (pro Person)

  const reminderSheet = (function () {
    const dialog = document.getElementById("reminders");
    const body = document.getElementById("rem-body");
    const status = document.getElementById("rem-status");
    let settings = null;
    let saving = Promise.resolve();
    let timer = null;

    function persist() {
      status.textContent = "Speichert …";
      saving = saving.then(async () => {
        try {
          const r = await api("reminders", { method: "PUT", body: settings });
          settings = r.settings;
          status.textContent = "Gespeichert";
        } catch (e) {
          status.textContent = "Nicht gespeichert: " + e.message;
        }
      });
    }
    function persistSoon() { clearTimeout(timer); timer = setTimeout(persist, 400); }

    const toggle = (text, get, set, hint) => {
      const box = el("input", { type: "checkbox", class: "switch" });
      box.checked = !!get();
      box.addEventListener("change", () => { set(box.checked); persistSoon(); render(); });
      return el("label", { class: "opt" }, el("span", { class: "opt-text" }, text, hint ? el("small", null, hint) : null), box);
    };
    const pick = (text, get, set) => {
      const box = el("input", { type: "checkbox" });
      box.checked = !!get();
      box.addEventListener("change", () => { set(box.checked); persistSoon(); });
      return el("label", { class: "pill" }, box, el("span", null, text));
    };
    const timeInput = (get, set) => {
      const inp = el("input", { type: "time", value: get(), "aria-label": "Uhrzeit" });
      inp.addEventListener("change", () => { if (inp.value) { set(inp.value); persistSoon(); } });
      return inp;
    };
    function targetList(items, key, empty) {
      if (!items.length) return el("p", { class: "hint" }, empty);
      return el("div", { class: "targets" }, items.map((it) => {
        const box = el("input", { type: "checkbox" });
        box.checked = settings[key].includes(it.id);
        box.addEventListener("change", () => {
          settings[key] = box.checked ? [...settings[key], it.id] : settings[key].filter((x) => x !== it.id);
          persistSoon();
          render();
        });
        return el("label", { class: "target" }, box, el("span", null, it.name));
      }));
    }

    let info = null;
    let integ = null;
    let integBusy = false;
    let integMsg = null;

    async function integAction(kind) {
      integBusy = true; integMsg = null; render();
      try {
        const r = await api("integration/" + kind, { method: "POST" });
        if (kind === "restart") {
          integMsg = "Home Assistant startet neu. Das dauert etwa eine Minute, danach hier auf „Verbinden“ tippen.";
          integ = { ...integ, restart_needed: false, restarting: true };
        } else {
          integ = r;
          if (kind === "install") integMsg = "Kopiert. Jetzt Home Assistant neu starten, damit es die Integration lädt.";
          if (kind === "connect") integMsg = "Verbunden. Die Liste „Haushalt“ steht jetzt in Home Assistant bereit.";
        }
      } catch (e) {
        integMsg = e.message;
      }
      integBusy = false;
      render();
    }

    function integrationSection() {
      if (!integ) return null;
      const btn = (label, kind, primary) => el("button", {
        type: "button", class: primary ? "primary-sm" : "secondary", disabled: integBusy, onclick: () => integAction(kind),
      }, label);
      let state, actions = [];
      if (!integ.config_access) {
        state = "Das Add-on hat noch keinen Zugriff auf den Home-Assistant-Ordner. Bitte auf Version 0.5.0 aktualisieren und das Add-on neu starten.";
      } else if (!integ.installed) {
        state = "Nicht installiert. Damit erscheinen eure Listen in Home Assistant, im iPhone-Widget, bei Assist und Siri.";
        actions = [btn("Integration installieren", "install", true)];
      } else if (integ.restart_needed) {
        state = "Installiert (" + integ.installed + "). Home Assistant muss einmal neu starten.";
        actions = [btn("Home Assistant neu starten", "restart", true)];
      } else if (integ.installed !== integ.bundled) {
        state = "Update verfügbar: " + integ.installed + " → " + integ.bundled + ".";
        actions = [btn("Aktualisieren", "install", true)];
      } else if (!integ.connected) {
        state = "Installiert, aber noch nicht eingerichtet.";
        actions = [btn("Verbinden", "connect", true), btn("Neu starten", "restart")];
      } else {
        state = integ.entry_state && integ.entry_state !== "loaded"
          ? "Verbunden, Status: " + integ.entry_state + ". Ein Neustart von Home Assistant hilft meist."
          : "Verbunden (" + integ.installed + "). Weitere Listen wählst du in Home Assistant unter Geräte & Dienste → Heim-To-do → Konfigurieren.";
        if (integ.entry_state && integ.entry_state !== "loaded") actions = [btn("Neu starten", "restart")];
      }
      return el("div", null,
        el("h3", null, "Home-Assistant-Integration"),
        el("div", { class: "group integ" },
          el("p", { class: "integ-state" + (integ.connected && (!integ.entry_state || integ.entry_state === "loaded") ? " ok" : "") }, state),
          integMsg ? el("p", { class: "hint" }, integMsg) : null,
          integ.error ? el("p", { class: "hint warn" }, integ.error) : null,
          actions.length ? el("div", { class: "integ-actions" }, actions) : null));
    }

    function render() {
      if (!settings) {
        body.replaceChildren(...[integrationSection(), el("p", { class: "hint warn" },
          "Erinnerungen brauchen Zugriff auf Home Assistant. Aktualisiere das Add-on und starte es neu.")].filter(Boolean));
        return;
      }
      const hasPhone = settings.phones.length > 0, hasSpeaker = settings.speakers.length > 0;
      const channels = (cfg) => el("div", { class: "pills" },
        pick("Handy", () => cfg.phone, (v) => { cfg.phone = v; }),
        pick("Alexa", () => cfg.speaker, (v) => { cfg.speaker = v; }));
      const timed = (title, hint, cfg) => el("div", { class: "group" },
        toggle(title, () => cfg.enabled, (v) => { cfg.enabled = v; }, hint),
        cfg.enabled ? el("div", { class: "sub" }, timeInput(() => cfg.time, (v) => { cfg.time = v; }), channels(cfg)) : null);

      const missing = !hasPhone && !hasSpeaker
        ? el("p", { class: "hint warn" }, "Wähle oben mindestens ein Handy oder eine Alexa, sonst kommt nichts an.") : null;

      const integNode = integrationSection();
      const integFirst = integ && !integ.connected;
      body.replaceChildren(...[
        integFirst ? integNode : null,
        info.error ? el("p", { class: "hint warn" }, info.error) : null,
        el("h2", { class: "sheet-sec" }, "Erinnerungen"),
        el("h3", null, "Wohin"),
        el("p", { class: "label" }, "Handy (Home-Assistant-App)"),
        targetList(info.phones, "phones", "Kein Handy gefunden. Installiere die Home-Assistant-App und melde dich dort an."),
        el("p", { class: "label" }, "Alexa und andere Lautsprecher"),
        targetList(info.speakers, "speakers", "Kein Lautsprecher gefunden. Richte in Home Assistant die Integration „Alexa Devices“ ein."),
        missing,

        el("h3", null, "Wann"),
        timed("Morgenübersicht", "Was heute fällig ist", settings.morning),
        timed("Abendcheck", "Nur wenn noch etwas offen ist", settings.evening),
        el("div", { class: "group" },
          el("div", { class: "opt" }, el("span", { class: "opt-text" }, "Aufgaben mit Uhrzeit",
            el("small", null, "Zur eingestellten Zeit, am Handy mit Erledigt, In 1 Stunde und Morgen"))),
          el("div", { class: "sub" }, channels(settings.tasks))),

        el("h3", null, "Alexa"),
        el("div", { class: "group" },
          toggle("Nur wenn ich zu Hause bin", () => settings.speaker_only_home, (v) => { settings.speaker_only_home = v; },
            info.person ? null : "Für dein Konto ist keine Person in Home Assistant verknüpft, Ansagen kommen dann immer"),
          toggle("Nur Haushaltsaufgaben vorlesen", () => settings.speaker_household_only, (v) => { settings.speaker_household_only = v; },
            "Privates und Arbeit bleiben auf dem Handy")),
        el("h3", null, "Übersicht"),
        el("div", { class: "group" },
          toggle("Arbeitsaufgaben einbeziehen", () => settings.work_in_summary, (v) => { settings.work_in_summary = v; })),

        el("div", { class: "sheet-foot" },
          el("button", { type: "button", class: "secondary", disabled: !hasPhone && !hasSpeaker, onclick: test }, "Test senden"),
          el("span", { class: "hint" }, "Erinnerungen gelten nur für dich. Jana stellt ihre eigenen ein.")),
        integFirst ? null : integNode,
      ].filter(Boolean));
    }

    async function test(ev) {
      const btn = ev.currentTarget;
      btn.disabled = true;
      await saving;
      try {
        const r = await api("reminders/test", { method: "POST" });
        status.textContent = r.errors.length ? "Fehler: " + r.errors[0] : r.sent + " Testnachricht" + (r.sent === 1 ? "" : "en") + " gesendet";
      } catch (e) { status.textContent = e.message; }
      btn.disabled = false;
    }

    async function open() {
      status.textContent = "";
      body.replaceChildren(el("p", { class: "hint" }, "Lade …"));
      dialog.showModal();
      integMsg = null;
      settings = null;
      try {
        [info, integ] = await Promise.all([api("reminders"), api("integration").catch(() => null)]);
      } catch (e) {
        body.replaceChildren(el("p", { class: "hint warn" }, e.message));
        return;
      }
      if (info.available) settings = info.settings;
      render();
    }

    document.getElementById("open-reminders").addEventListener("click", open);
    document.getElementById("rem-close").addEventListener("click", async () => {
      if (timer) { clearTimeout(timer); timer = null; persist(); }
      await saving;
      dialog.close();
    });
    dialog.addEventListener("close", () => { if (timer) { clearTimeout(timer); timer = null; persist(); } });
    return { open };
  })();

  // ---------- Laden und Abgleich

  async function refresh() {
    if (state.dragging) return;
    try {
      const [me, data] = await Promise.all([api("me"), api("tasks")]);
      state.me = me;
      state.users = me.users;
      state.tasks = data.tasks;
      if (state.expanded != null && !state.tasks.some((t) => t.id === state.expanded)) state.expanded = null;
      render();
    } catch (e) {
      document.getElementById("lists").replaceChildren(el("p", { class: "empty" }, "Keine Verbindung: " + e.message));
    }
  }

  document.querySelectorAll(".ctx button").forEach((b) => b.addEventListener("click", () => {
    state.ctx = b.dataset.ctx;
    save("ctx", state.ctx);
    render();
  }));

  // Tastatur: n = neue Aufgabe, Esc = zuklappen
  document.addEventListener("keydown", (ev) => {
    const typing = ev.target.closest && ev.target.closest("input, textarea, select");
    if (ev.key === "Escape" && state.expanded != null) { ev.preventDefault(); expand(null); }
    else if (!typing && !ev.metaKey && !ev.ctrlKey && !ev.altKey && (ev.key === "n" || ev.key === "N")) { ev.preventDefault(); addForm.focus(); }
  });

  function busy() {
    const a = document.activeElement;
    return state.dragging || state.expanded != null || document.getElementById("reminders").open || (a && a.closest && a.closest("#add-details"));
  }
  setInterval(() => { if (!document.hidden && !busy()) refresh(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !busy()) refresh(); });

  renderHeader();
  addForm.restore();
  refresh();
})();
