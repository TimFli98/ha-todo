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
    return { title: t.replace(/\s+/g, " ").trim(), area, owner, due: due || null, repeat: repeat || null, notes: "" };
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
    repeat.addEventListener("change", () => changed("repeat"));
    notes.addEventListener("input", () => changed("notes"));

    function set(v, only) {
      const want = (k) => !only || only.has(k);
      if (want("area")) area.value = v.area;
      if (want("owner")) owner.value = v.owner || "alle";
      if (want("due")) due.value = v.due || "";
      if (want("repeat")) repeat.value = v.repeat || "";
      if (want("notes")) notes.value = v.notes || "";
      sync();
    }
    function read() {
      return {
        area: area.value,
        owner: area.value === "haushalt" ? owner.value : state.me && state.me.id,
        due: due.value || null,
        repeat: repeat.value || null,
        notes: notes.value,
      };
    }
    set(values);

    const label = (text, ctrl) => el("label", null, el("span", null, text), ctrl);
    const node = el("div", { class: "fields" },
      el("div", { class: "row" }, label("Bereich", area), label("Person", owner)),
      el("div", { class: "row" }, label("Fällig", due), label("Wiederholen", repeat)),
      chips,
      label("Notiz", notes));
    return { node, set, read };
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

  function taskRow(t) {
    const done = !!t.done_at;
    const late = !done && t.due && t.due < addDays(0);
    const meta = [late ? el("span", { class: "late" }, "überfällig " + describeDue(t.due)) : describeDue(t.due), AREA[t.area]];
    if (t.repeat) meta.push(REPEAT[t.repeat]);
    if (t.source) meta.push(t.source);
    const metaNodes = meta.flatMap((m, i) => (i ? [" · ", m] : [m]));
    const open = state.expanded === t.id;

    const li = el("li", { class: "task" + (done ? " done" : "") + (open ? " open" : "") },
      el("div", { class: "line" },
        el("button", { class: "check", type: "button", "aria-label": done ? "Wieder öffnen" : "Erledigt", onclick: () => toggle(t) }, el("span")),
        el("button", { class: "body", type: "button", "aria-expanded": String(open), onclick: () => expand(open ? null : t.id) },
          el("span", { class: "title" }, t.title),
          el("span", { class: "meta" }, metaNodes),
          t.notes && !open ? el("span", { class: "note" }, t.notes.split("\n")[0]) : null),
        !done && !open ? moveButton(t) : null,
        el("span", { class: "who", title: t.area === "haushalt" ? userName(t.owner) : null }, t.area === "haushalt" ? initials(t.owner) : "")));
    if (open) li.append(editor(t));
    return li;
  }

  function moveButton(t) {
    // Heute fällige (und überfällige) Aufgaben: auf morgen schieben. Alles Spätere: auf heute holen.
    const dueNow = t.due && t.due <= addDays(0);
    return dueNow
      ? el("button", { class: "pull down", type: "button", "aria-label": "Auf morgen schieben", onclick: () => patch(t, { due: addDays(1) }) }, "Morgen")
      : el("button", { class: "pull up", type: "button", "aria-label": "Auf heute holen", onclick: () => patch(t, { due: addDays(0) }) }, "Heute");
  }

  // Aufgeklappte Aufgabe: jede Änderung wird sofort gespeichert (Text nach kurzer Pause)
  function editor(t) {
    const title = el("input", { name: "title", value: t.title, required: true, "aria-label": "Titel", enterkeyhint: "done" });
    const error = el("p", { class: "error", role: "alert" });
    const status = el("span", { class: "status", "aria-live": "polite" }, state.justSaved === t.id ? "Gespeichert" : "");
    state.justSaved = null;
    let timer = null;
    let queue = Promise.resolve();

    function save(rerender) {
      clearTimeout(timer);
      timer = null;
      const body = { title: title.value.trim() || t.title, ...fields.read() };
      status.textContent = "Speichert …";
      queue = queue.then(async () => {
        try {
          const r = await api("tasks/" + t.id, { method: "PATCH", body });
          const i = state.tasks.findIndex((x) => x.id === t.id);
          if (i >= 0) state.tasks[i] = r.task;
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
    function saveSoon() {
      status.textContent = "";
      clearTimeout(timer);
      timer = setTimeout(() => save(false), 700);
    }

    // Auswahlfelder und Datum: sofort speichern; Notiz: nach kurzer Tipp-Pause
    const fields = detailFields(t, (field) => (field === "notes" ? saveSoon() : save(true)));
    title.addEventListener("input", saveSoon);
    title.addEventListener("blur", () => { if (timer) save(false); });
    fields.node.querySelector("textarea").addEventListener("blur", () => { if (timer) save(false); });

    state.flush = () => (timer ? save(false) : queue);

    const form = el("form", { class: "editor" },
      el("label", null, el("span", null, "Titel"), title),
      fields.node, error,
      el("div", { class: "actions" },
        el("button", { type: "button", class: "danger", onclick: () => remove(t, error) }, "Löschen"),
        el("span", { class: "spacer" }),
        status,
        el("button", { type: "button", class: "primary", onclick: () => expand(null) }, "Fertig")));
    form.addEventListener("submit", (ev) => { ev.preventDefault(); expand(null); });
    form.addEventListener("keydown", (ev) => { if (ev.key === "Escape") expand(null); });
    return form;
  }

  async function expand(id) {
    // Erst ausstehende Änderungen der offenen Aufgabe speichern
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
      if (row) row.scrollIntoView({ block: "nearest" });
    }
  }

  function render() {
    renderHeader();
    const g = groups();
    const main = document.getElementById("lists");
    const doneCount = g.today.filter((t) => t.done_at).length;
    document.getElementById("progress").textContent = g.today.length ? doneCount + " / " + g.today.length + " erledigt" : "";

    const section = (title, items, opts) => {
      const list = el("ul", null, items.map(taskRow));
      const head = [title, el("span", { class: "count" }, items.length)];
      if (opts.collapsible) {
        const hasOpen = items.some((t) => t.id === state.expanded);
        const d = el("details", { open: hasOpen || load("open." + opts.key) === "1" || (opts.openByDefault && load("open." + opts.key) == null) },
          el("summary", null, head), list);
        d.addEventListener("toggle", () => save("open." + opts.key, d.open ? "1" : "0"));
        return d;
      }
      return el("section", null, el("h2", null, head),
        items.length ? list : el("p", { class: "empty" }, "Für heute ist nichts offen."));
    };

    main.replaceChildren(...[
      section("Heute", g.today, {}),
      g.tomorrow.length ? section("Morgen", g.tomorrow, { collapsible: true, key: "tomorrow", openByDefault: true }) : null,
      g.week.length ? section("Diese Woche", g.week, { collapsible: true, key: "week" }) : null,
      g.later.length ? section("Später", g.later, { collapsible: true, key: "later" }) : null,
    ].filter(Boolean));
    addForm.refresh();
  }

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
      const auto = new Set(["area", "owner", "due", "repeat"].filter((k) => !manual.has(k)));
      fields.set(p, auto);
    }
    function showPreview() {
      const p = current();
      const parts = [AREA[p.area]];
      if (p.area === "haushalt") parts.push(userName(p.owner));
      parts.push(describeDue(p.due));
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
      try {
        await api("tasks", { method: "POST", body: p });
        input.value = "";
        manual = new Set();
        if (fields) fields.set(parse(""));
      } catch (e) { alert(e.message); }
      refresh();
      input.focus();
    });

    return {
      refresh() {
        // Personenliste kann sich geändert haben: Felder neu aufbauen, solange nichts von Hand gesetzt ist
        if (!panel.hidden && manual.size === 0) { build(); syncFromText(); }
        showPreview();
      },
      restore() { if (load("details") === "1") setOpen(true); },
    };
  })();

  // ---------- Aktionen

  async function refresh() {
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

  async function patch(t, body) {
    try {
      await api("tasks/" + t.id, { method: "PATCH", body });
    } catch (e) { alert(e.message); }
    refresh();
  }

  function toggle(t) { patch(t, { done: !t.done_at }); }

  async function remove(t, error) {
    if (!confirm("Aufgabe löschen?")) return;
    try {
      await api("tasks/" + t.id, { method: "DELETE" });
      state.flush = null;
      state.expanded = null;
      refresh();
    } catch (e) { error.textContent = e.message; }
  }

  document.querySelectorAll(".ctx button").forEach((b) => b.addEventListener("click", () => {
    state.ctx = b.dataset.ctx;
    save("ctx", state.ctx);
    render();
  }));

  // ---------- Abgleich zwischen Geräten (nicht während man etwas bearbeitet)

  function busy() {
    const a = document.activeElement;
    return state.expanded != null || (a && a.closest && a.closest("#add-details"));
  }
  setInterval(() => { if (!document.hidden && !busy()) refresh(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !busy()) refresh(); });

  renderHeader();
  addForm.restore();
  refresh();
})();
