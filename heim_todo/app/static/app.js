// Heim-To-do Oberfläche: ohne Framework, ohne Build-Schritt.
// Alle Pfade sind relativ, damit es unter dem Ingress-Pfad von Home Assistant läuft.
(function () {
  "use strict";

  const AREA = { haushalt: "Haushalt", privat: "Privat", arbeit: "Arbeit" };
  const WEEKDAYS = ["sonntag", "montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag"];
  const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

  const state = {
    me: null,
    users: [],
    tasks: [],
    ctx: load("ctx") || "alles",
    editing: null,
  };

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
    if (area !== "haushalt") owner = state.me && state.me.id;
    return { title: t.replace(/\s+/g, " ").trim(), area, owner, due: due || null, repeat: repeat || null };
  }

  function describeDue(due) {
    if (!due) return "ohne Datum";
    const d = daysBetween(addDays(0), due);
    if (d === 0) return "heute";
    if (d === 1) return "morgen";
    if (d === 2) return "übermorgen";
    if (d < 0) return d === -1 ? "seit gestern" : "seit " + -d + " Tagen";
    const date = new Date(due + "T12:00");
    return WEEKDAYS[date.getDay()].replace(/^./, (c) => c.toUpperCase()) + ", " + date.getDate() + ". " + MONTHS[date.getMonth()];
  }

  // ---------- Sichtbarkeit und Gruppen

  function inContext(t) {
    if (state.ctx === "alles") return true;
    if (state.ctx === "arbeit") return t.area === "arbeit";
    return t.area !== "arbeit";
  }

  function groups() {
    const today = addDays(0), tomorrow = addDays(1), weekEnd = addDays(7);
    const list = state.tasks.filter(inContext);
    const doneToday = (t) => t.done_at && t.done_at.slice(0, 10) === today;
    const open = list.filter((t) => !t.done_at);
    const byDue = (a, b) => (a.due || "9999").localeCompare(b.due || "9999") || a.id - b.id;
    return {
      today: open.filter((t) => t.due && t.due <= today).sort(byDue)
        .concat(list.filter((t) => doneToday(t) && t.due && t.due <= today)),
      tomorrow: open.filter((t) => t.due === tomorrow).sort(byDue),
      week: open.filter((t) => t.due && t.due > tomorrow && t.due <= weekEnd).sort(byDue),
      later: open.filter((t) => !t.due || t.due > weekEnd).sort(byDue),
    };
  }

  // ---------- Darstellung

  function renderHeader() {
    const now = new Date();
    document.getElementById("weekday").textContent = WEEKDAYS[now.getDay()];
    document.getElementById("day").textContent = now.getDate() + ". " + MONTHS[now.getMonth()];
    document.getElementById("me").textContent = state.me ? state.me.name : "";
    document.querySelectorAll(".ctx button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.ctx === state.ctx)));
  }

  function taskRow(t, withLater) {
    const done = !!t.done_at;
    const today = addDays(0);
    const late = !done && t.due && t.due < today;
    const meta = [];
    if (late) meta.push(el("span", { class: "late" }, "überfällig " + describeDue(t.due)));
    else if (t.due && t.due > addDays(0)) meta.push(describeDue(t.due));
    meta.push(AREA[t.area]);
    if (t.source) meta.push(t.source);
    if (t.repeat) meta.push({ daily: "täglich", weekly: "wöchentlich", monthly: "monatlich" }[t.repeat]);
    const metaNodes = meta.flatMap((m, i) => (i ? [" · ", m] : [m]));

    return el("li", { class: "task" + (done ? " done" : "") },
      el("button", { class: "check", type: "button", "aria-label": done ? "Wieder öffnen" : "Erledigt", onclick: () => toggle(t) }, el("span")),
      el("button", { class: "body", type: "button", onclick: () => openEdit(t) },
        el("span", { class: "title" }, t.title),
        el("span", { class: "meta" }, metaNodes)),
      withLater && !done ? el("button", { class: "later", type: "button", onclick: () => patch(t, { due: addDays(1) }) }, "morgen") : null,
      el("span", { class: "who", title: t.area === "haushalt" ? userName(t.owner) : null }, t.area === "haushalt" ? initials(t.owner) : ""));
  }

  function render() {
    renderHeader();
    const g = groups();
    const main = document.getElementById("lists");
    const doneCount = g.today.filter((t) => t.done_at).length;
    document.getElementById("progress").textContent = g.today.length ? doneCount + " / " + g.today.length + " erledigt" : "";

    const section = (title, items, opts) => {
      const list = el("ul", null, items.map((t) => taskRow(t, opts.later)));
      const head = [title, el("span", { class: "count" }, items.length)];
      if (opts.collapsible) {
        const d = el("details", { open: load("open." + opts.key) === "1" || (opts.openByDefault && load("open." + opts.key) == null) },
          el("summary", null, head), list);
        d.addEventListener("toggle", () => save("open." + opts.key, d.open ? "1" : "0"));
        return d;
      }
      return el("section", null, el("h2", null, head),
        items.length ? list : el("p", { class: "empty" }, "Für heute ist nichts offen."));
    };

    main.replaceChildren(...[
      section("Heute", g.today, { later: true }),
      g.tomorrow.length ? section("Morgen", g.tomorrow, { collapsible: true, key: "tomorrow", openByDefault: true }) : null,
      g.week.length ? section("Diese Woche", g.week, { collapsible: true, key: "week" }) : null,
      g.later.length ? section("Später", g.later, { collapsible: true, key: "later" }) : null,
    ].filter(Boolean));
    updatePreview();
  }

  function updatePreview() {
    const input = document.getElementById("add-input");
    const p = parse(input.value);
    const parts = [AREA[p.area]];
    if (p.area === "haushalt") parts.push(userName(p.owner));
    parts.push(describeDue(p.due));
    if (p.repeat) parts.push({ daily: "täglich", weekly: "wöchentlich", monthly: "monatlich" }[p.repeat]);
    document.getElementById("add-preview").textContent = (input.value.trim() ? "→ " : "Landet in: ") + parts.join(" · ");
  }

  // ---------- Aktionen

  async function refresh() {
    try {
      const [me, data] = await Promise.all([api("me"), api("tasks")]);
      state.me = me;
      state.users = me.users;
      state.tasks = data.tasks;
      render();
    } catch (e) {
      document.getElementById("lists").replaceChildren(el("p", { class: "empty" }, "Keine Verbindung: " + e.message));
    }
  }

  async function patch(t, body) {
    try {
      await api("tasks/" + t.id, { method: "PATCH", body });
    } catch (e) { alert(e.message); }
    refresh();
  }

  function toggle(t) { patch(t, { done: !t.done_at }); }

  document.getElementById("add").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const input = document.getElementById("add-input");
    const p = parse(input.value);
    if (!p.title) return;
    try {
      await api("tasks", { method: "POST", body: p });
      input.value = "";
    } catch (e) { alert(e.message); }
    refresh();
  });
  document.getElementById("add-input").addEventListener("input", updatePreview);

  document.querySelectorAll(".ctx button").forEach((b) => b.addEventListener("click", () => {
    state.ctx = b.dataset.ctx;
    save("ctx", state.ctx);
    render();
  }));

  // ---------- Bearbeiten-Dialog

  const dialog = document.getElementById("edit");
  const form = document.getElementById("edit-form");
  const f = form.elements; // form.title wäre das title-Attribut des Formulars

  function openEdit(t) {
    state.editing = t;
    f.title.value = t.title;
    f.area.value = t.area;
    f.owner.replaceChildren(
      el("option", { value: "alle" }, "alle"),
      ...state.users.map((u) => el("option", { value: u.id }, u.name)));
    f.owner.value = t.owner;
    f.due.value = t.due || "";
    f.repeat.value = t.repeat || "";
    f.notes.value = t.notes || "";
    document.getElementById("edit-error").textContent = "";
    syncOwnerField();
    dialog.showModal();
  }
  function syncOwnerField() { f.owner.disabled = f.area.value !== "haushalt"; }
  f.area.addEventListener("change", syncOwnerField);

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = {
      title: f.title.value, area: f.area.value, due: f.due.value || null,
      repeat: f.repeat.value || null, notes: f.notes.value,
    };
    if (f.area.value === "haushalt") body.owner = f.owner.value;
    try {
      await api("tasks/" + state.editing.id, { method: "PATCH", body });
      dialog.close();
      refresh();
    } catch (e) { document.getElementById("edit-error").textContent = e.message; }
  });
  document.getElementById("edit-cancel").addEventListener("click", () => dialog.close());
  document.getElementById("edit-delete").addEventListener("click", async () => {
    if (!confirm("Aufgabe löschen?")) return;
    try {
      await api("tasks/" + state.editing.id, { method: "DELETE" });
      dialog.close();
      refresh();
    } catch (e) { document.getElementById("edit-error").textContent = e.message; }
  });

  // ---------- Abgleich zwischen Geräten

  setInterval(() => { if (!document.hidden && !dialog.open) refresh(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

  renderHeader();
  refresh();
})();
