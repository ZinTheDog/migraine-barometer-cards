// Unit tests for the card. Run with: node --test
// No npm packages: Node's built-in test runner and assert only.
// All data is synthetic (made-up people "Alex" and "Jordan").

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The card file defines custom elements when it loads. Node has no
// browser, so give it just enough to load: these stubs are never rendered.
globalThis.HTMLElement = class {
  attachShadow() {
    this.shadowRoot = { addEventListener() {}, removeEventListener() {} };
    return this.shadowRoot;
  }
  setAttribute() {}
  removeAttribute() {}
};
globalThis.customElements = { get: () => undefined, define: () => {} };
globalThis.window = globalThis;
globalThis.CSS = { escape: (value) => String(value).replace(/[^\w-]/g, "\\$&") };

const card = await import("../dist/migraine-barometer-cards.js");
const { buildEditRequest, cleanSummary, esc, fromInput, listPeople, personEntities, toInput } = card;
const proto = card.MigraineBarometerCard.prototype;
const SOURCE = readFileSync(new URL("../dist/migraine-barometer-cards.js", import.meta.url), "utf8");

/* --- Names ----------------------------------------------------------- */

test("the Log card registers its new type and picker entry", () => {
  const entry = window.customCards.find((c) => c.type === "migraine-barometer-log-card");
  assert.ok(entry);
  assert.equal(entry.name, "Migraine Barometer Log");
  assert.ok(SOURCE.includes('EDITOR_TAG = "migraine-barometer-log-card-editor"'));
  assert.ok(!/["']migraine-barometer-card["'-]/.test(SOURCE), "old type is gone");
});

/* --- Times ----------------------------------------------------------- */

test("toInput shows a time as wall-clock time in the given zone", () => {
  const instant = new Date("2026-12-10T14:15:00Z");
  assert.equal(toInput(instant, "America/New_York"), "2026-12-10T09:15");
  assert.equal(toInput(instant, "Asia/Kolkata"), "2026-12-10T19:45");
  assert.equal(toInput(instant, "UTC"), "2026-12-10T14:15");
  assert.equal(toInput(null, "UTC"), "");
});

test("fromInput reads wall-clock time in the given zone", () => {
  assert.equal(fromInput("2026-12-10T09:15", "America/New_York").toISOString(), "2026-12-10T14:15:00.000Z");
  assert.equal(fromInput("2026-07-01T10:00", "Europe/London").toISOString(), "2026-07-01T09:00:00.000Z");
  assert.equal(fromInput("2026-12-10T10:00", "Asia/Kolkata").toISOString(), "2026-12-10T04:30:00.000Z");
  assert.equal(fromInput("", "UTC"), null);
  assert.equal(fromInput("not a time", "UTC"), null);
});

test("fromInput handles the spring-forward day", () => {
  // 2026-03-08: New York clocks jump from 02:00 to 03:00 (EST to EDT).
  assert.equal(fromInput("2026-03-08T01:30", "America/New_York").toISOString(), "2026-03-08T06:30:00.000Z");
  assert.equal(fromInput("2026-03-08T03:30", "America/New_York").toISOString(), "2026-03-08T07:30:00.000Z");
});

test("toInput and fromInput round-trip every hour across a year", () => {
  for (const zone of ["America/New_York", "Europe/London", "Australia/Sydney", "Asia/Kolkata"]) {
    for (let h = 0; h < 365 * 24; h += 7) {
      const instant = new Date(Date.UTC(2026, 0, 1) + h * 3600 * 1000);
      const back = fromInput(toInput(instant, zone), zone);
      // Inside the repeated hour when clocks go back, either reading is fine.
      const diff = Math.abs(back - instant);
      assert.ok(diff === 0 || diff === 3600 * 1000, `${zone} ${instant.toISOString()}`);
    }
  }
});

/* --- Finding the person ---------------------------------------------- */

const HASS = {
  entities: {
    // Renamed entity IDs: found by device and translation key, not by name.
    "binary_sensor.renamed_a": { entity_id: "binary_sensor.renamed_a", platform: "migraine_barometer", device_id: "dev-alex", translation_key: "attack_in_progress" },
    "sensor.alex_days": { entity_id: "sensor.alex_days", platform: "migraine_barometer", device_id: "dev-alex", translation_key: "days_since_last_attack" },
    "sensor.other_integration": { entity_id: "sensor.other_integration", platform: "something_else", device_id: "dev-alex", translation_key: "last_attack" },
    "binary_sensor.jordan_attack": { entity_id: "binary_sensor.jordan_attack", platform: "migraine_barometer", device_id: "dev-jordan", translation_key: "attack_in_progress" },
    "sensor.jordan_last": { entity_id: "sensor.jordan_last", platform: "migraine_barometer", device_id: "dev-jordan", translation_key: "last_attack" },
    "light.kitchen": { entity_id: "light.kitchen", platform: "hue", device_id: "dev-light" },
  },
  devices: {
    "dev-alex": { name: "Alex" },
    "dev-jordan": { name: "Jordan", name_by_user: "Jo" },
  },
};

test("personEntities finds the person's own entities by translation key", () => {
  const found = personEntities(HASS, "binary_sensor.renamed_a");
  assert.equal(found.name, "Alex");
  assert.equal(found.deviceId, "dev-alex");
  assert.deepEqual(found.byKey, {
    attack_in_progress: "binary_sensor.renamed_a",
    days_since_last_attack: "sensor.alex_days",
  });
});

test("personEntities refuses entities that aren't this integration's", () => {
  assert.equal(personEntities(HASS, "light.kitchen"), null);
  assert.equal(personEntities(HASS, "binary_sensor.missing"), null);
  assert.equal(personEntities({}, "binary_sensor.renamed_a"), null);
});

test("listPeople lists each person once, by their device's name", () => {
  assert.deepEqual(
    listPeople(HASS).map((p) => [p.name, p.entity_id]),
    [
      ["Alex", "binary_sensor.renamed_a"],
      ["Jo", "binary_sensor.jordan_attack"],
    ],
  );
});

/* --- Saving History's changes ---------------------------------------- */

test("buildEditRequest sends only what changed", () => {
  const { data } = buildEditRequest("e1", {
    onset: "2026-12-01T09:00:00.000Z",
    fields: { headache_severity: 6, nausea: false, aura_type: ["visual"] },
  });
  assert.deepEqual(data, {
    entry_id: "e1",
    onset: "2026-12-01T09:00:00.000Z",
    headache_severity: 6,
    nausea: false,
    aura_type: ["visual"],
  });
});

test("buildEditRequest clears emptied values", () => {
  const { data } = buildEditRequest("e1", {
    aura_end: null,
    medications: [],
    fields: { notes: null, stress: null },
  });
  assert.deepEqual(data, { entry_id: "e1", clear: ["aura_end", "medications", "notes", "stress"] });
});

test("buildEditRequest sends the medication list, trimmed", () => {
  const { data } = buildEditRequest("e1", {
    medications: [
      { name: " Fakeprofen ", time: "2026-12-01T09:30:00.000Z" },
      { name: "Examplitriptan", time: null },
    ],
    fields: {},
  });
  assert.deepEqual(data.medications, [
    { name: "Fakeprofen", time: "2026-12-01T09:30:00.000Z" },
    { name: "Examplitriptan" },
  ]);
});

test("buildEditRequest refuses a medication without a name", () => {
  const result = buildEditRequest("e1", { medications: [{ name: "  " }], fields: {} });
  assert.equal(result.data, undefined);
  assert.match(result.error, /name/);
});

/* --- Saving the open attack ------------------------------------------ */

function fakeCard(fields = {}) {
  const calls = [];
  return {
    calls,
    _openEntry: { entry_id: "open1", fields: { ...fields } },
    _lastOpenId: "open1",
    _typing: {},
    _history: { full: { fields: {} }, draft: { fields: {} } },
    _call: async (service, data) => calls.push([service, data]),
    _run: async (fn) => fn(),
  };
}

test("an open attack's field is saved with update", async () => {
  const fake = fakeCard();
  proto._setField.call(fake, "o", "nausea", true);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(fake.calls, [["update", { nausea: true }]]);
});

test("an open attack's field is emptied with edit_entry's clear", async () => {
  const fake = fakeCard({ notes: "Example note" });
  proto._setField.call(fake, "o", "notes", null);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(fake.calls, [["edit_entry", { entry_id: "open1", clear: ["notes"] }]]);
});

test("an unchanged value isn't sent", async () => {
  const fake = fakeCard({ headache_severity: 4 });
  proto._setField.call(fake, "o", "headache_severity", 4);
  proto._setField.call(fake, "o", "stress", null); // empty and still empty
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(fake.calls, []);
});

test("History keeps changes as a draft and drops ones put back", () => {
  const fake = fakeCard();
  fake._history.full.fields = { stress: 3 };
  proto._setField.call(fake, "h", "stress", 5);
  assert.deepEqual(fake._history.draft.fields, { stress: 5 });
  proto._setField.call(fake, "h", "stress", 3);
  assert.deepEqual(fake._history.draft.fields, {});
  assert.deepEqual(fake.calls, []);
});

/* --- Rendering a field ----------------------------------------------- */

function renderField(field, value) {
  const fake = { _hass: { locale: {}, config: {} }, _typing: {}, _busy: false, _disabled: () => "" };
  return proto._fieldHtml.call(fake, "h", field, value);
}

test("text is escaped, so notes can't inject markup", () => {
  const html = renderField({ key: "notes", kind: "text", max_length: 2000 }, '</textarea><img src=x onerror="alert(1)">');
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;img"));
});

test("a yes/no field offers Not recorded, Yes and No, with the value picked", () => {
  const html = renderField({ key: "nausea", kind: "boolean" }, false);
  for (const label of ["Not recorded", "Yes", "No"]) assert.ok(html.includes(`<span>${label}</span>`));
  assert.match(html, /value="false"[^>]*\n?\s*checked/);
});

test("a multiple-choice field ticks each picked option", () => {
  const html = renderField(
    { key: "aura_type", kind: "multiselect", options: ["visual", "sensory", "speech"] },
    ["visual", "speech"],
  );
  assert.equal((html.match(/checked/g) || []).length, 2);
  assert.ok(html.includes("Visual (zigzags, flashes, blind spots)"));
});

test("a 0–10 number is a slider; a wider one is a number box with its unit", () => {
  assert.ok(renderField({ key: "stress", kind: "number", min: 0, max: 10, step: 1 }, null).includes('type="range"'));
  const sleep = renderField({ key: "sleep_hours", kind: "number", min: 0, max: 24, step: 0.5, unit: "h" }, 7.5);
  assert.ok(sleep.includes('type="number"'));
  assert.ok(sleep.includes('value="7.5"'));
  assert.ok(sleep.includes("<span>h</span>"));
});

/* --- Small helpers ---------------------------------------------------- */

test("cleanSummary drops the integration's trailing In progress", () => {
  assert.equal(cleanSummary("Severity 5/10; In progress"), "Severity 5/10");
  assert.equal(cleanSummary("In progress"), "");
  assert.equal(cleanSummary(null), "");
});

test("esc escapes the five HTML characters", () => {
  assert.equal(esc(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
});

/* --- Privacy rules ---------------------------------------------------- */

test("the card makes no outside network calls", () => {
  const urls = SOURCE.match(/https?:\/\/[^\s"'`)]+/g) || [];
  // The only web address is the documentation link shown in the card picker.
  assert.deepEqual(urls, ["https://github.com/ZinTheDog/migraine-barometer-cards"]);
  for (const call of ["fetch(", "XMLHttpRequest", "new WebSocket", "import(", "sendBeacon"]) {
    assert.ok(!SOURCE.includes(call), call);
  }
});

test("the card stores nothing in the browser and logs nothing", () => {
  for (const word of ["localStorage", "sessionStorage", "indexedDB", "document.cookie", "console."]) {
    assert.ok(!SOURCE.includes(word), word);
  }
});

test("the card never mentions coordinates", () => {
  assert.ok(!/latitude|longitude/i.test(SOURCE));
});

/* --- Medication: remember for next time ------------------------------- */

function medCard({ choice, other = "", known = ["Fakeprofen"], canRemember = true, remember = true }) {
  const calls = [];
  return {
    calls,
    _medications: known,
    _canRemember: canRemember,
    _med: { choice, other, time: null, follow: true, remember },
    _call: async (service, data) => calls.push([service, data]),
    _run: async (fn) => fn(),
    _refreshPerson: async () => {},
  };
}

test("a new medication is logged, then added to the person's list", async () => {
  const fake = medCard({ choice: "__other__", other: " Examplitriptan " });
  await proto._logMedication.call(fake);
  assert.deepEqual(fake.calls, [
    ["medication", { name: "Examplitriptan" }],
    ["add_medication", { name: "Examplitriptan" }],
  ]);
});

test("a medication already on the list (any case) isn't added again", async () => {
  const fake = medCard({ choice: "__other__", other: "fakeprofen" });
  await proto._logMedication.call(fake);
  assert.deepEqual(fake.calls, [["medication", { name: "fakeprofen" }]]);
});

test("nothing is added when Remember is unticked or the integration can't", async () => {
  for (const options of [{ remember: false }, { canRemember: false }]) {
    const fake = medCard({ choice: "__other__", other: "Examplitriptan", ...options });
    await proto._logMedication.call(fake);
    assert.deepEqual(fake.calls, [["medication", { name: "Examplitriptan" }]]);
  }
});

test("picking from the list logs it without adding anything", async () => {
  const fake = medCard({ choice: "Fakeprofen" });
  await proto._logMedication.call(fake);
  assert.deepEqual(fake.calls, [["medication", { name: "Fakeprofen" }]]);
});

/* --- Next steps: an earlier time -------------------------------------- */

test("an earlier aura end and headache-eased time go to the right actions", async () => {
  for (const [which, service, key] of [["aura", "aura_ended", "time"], ["end", "update", "end_time"]]) {
    const calls = [];
    const fake = Object.assign(Object.create(proto), {
      _hass: { locale: { time_zone: "server" }, config: { time_zone: "UTC" } },
      _stepValue: "2026-12-10T09:40",
      _stepEdit: which,
      _call: async (s, d) => calls.push([s, d]),
      _run: async (fn) => fn(),
    });
    await proto._saveStep.call(fake, which);
    assert.deepEqual(calls, [[service, { [key]: "2026-12-10T09:40:00.000Z" }]]);
    assert.equal(fake._stepEdit, null);
  }
});

/* --- Calm colours: contrast (WCAG 2.2 AA) ----------------------------- */

function luminance(hex) {
  const [r, g, b] = hex.match(/[0-9a-f]{2}/gi).map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const CALM = Object.fromEntries(
  [...SOURCE.match(/:host\(\[calm\]\) \{([^}]*)\}/)[1].matchAll(/--mb-([a-z-]+):\s*(#[0-9A-Fa-f]{6})/g)].map(
    (m) => [m[1], m[2]],
  ),
);
const NAVY = "#1F3A5F";

test("Calm text is readable (at least 4.5:1) on every Calm background", () => {
  const pairs = [
    ["text", NAVY], ["text", CALM.surface], ["text", CALM.field],
    ["muted", NAVY], ["muted", CALM.surface], ["muted", CALM.field],
    ["error", NAVY], ["error", CALM.field],
    ["on-accent", CALM.accent], ["on-start", CALM.start], ["on-ready", CALM.ready],
  ];
  for (const [name, background] of pairs) {
    const ratio = contrast(CALM[name], background);
    assert.ok(ratio >= 4.5, `${name} on ${background}: ${ratio.toFixed(2)}`);
  }
});

test("Calm borders, focus rings and highlights stand out (at least 3:1)", () => {
  for (const name of ["line", "accent", "ready"]) {
    const ratio = contrast(CALM[name], NAVY);
    assert.ok(ratio >= 3, `${name} on navy: ${ratio.toFixed(2)}`);
  }
});

/* --- Integration 0.0.26: end time for everyone ------------------------ */

// people.fields for someone with only Basics on, as 0.0.26 sends it:
// end_time is in the always-on "core" group.
const FIELDS_026 = [
  { key: "end_time", group: "core", kind: "time" },
  { key: "aura_side", group: "basics", kind: "select", options: ["left", "right", "both", "none"] },
  { key: "headache_severity", group: "basics", kind: "number", min: 0, max: 10, step: 1 },
  { key: "notes", group: "basics", kind: "text", max_length: 2000 },
];

const QUICK = new Set(["headache_severity", "notes", "end_time"]);

function stepsCard(fields, openEntry, attrs = {}) {
  return Object.assign(Object.create(proto), {
    _config: { person: "binary_sensor.alex_attack" },
    _hass: { locale: {}, config: {}, states: { "binary_sensor.alex_attack": { state: "on", attributes: attrs } } },
    _person: { fields, medications: [] },
    _openEntry: openEntry,
    _stepEdit: null,
    _busy: false,
    _typing: {},
    _openSections: new Set(),
  });
}

test("the Headache eased step shows for everyone when end_time is in core", () => {
  const html = stepsCard(FIELDS_026, { fields: {} })._renderSteps({}, null);
  assert.ok(html.includes('data-action="eased-now"'));
  assert.ok(html.includes("Headache eased"));
  assert.ok(html.includes("(optional)"));
  assert.ok(html.includes("Aura ended now"));
  assert.ok(html.includes("No aura"));
  // Aura is the current step until it's done.
  assert.match(html, /class="step\s+current"[^>]*>[\s\S]*?Aura ended/);
});

test("after the aura, Headache eased becomes the current step", () => {
  const card = stepsCard(FIELDS_026, { fields: {}, aura_end: "2026-12-10T09:40:00+00:00" });
  const html = card._renderSteps({}, null);
  assert.match(html, /class="step done\s*"/);
  assert.match(html, /class="step\s+current"[^>]*>[\s\S]*?Headache eased/);
});

test("the end time isn't folded into a section called core", () => {
  const html = stepsCard(FIELDS_026, { fields: {} })._groupedFields("h", {}, QUICK, "h");
  assert.ok(!/core/i.test(html.replace(/data-[a-z]+="[^"]*"/g, "")));
  assert.ok(!html.includes("end_time"));
});

test("a name with a comma is logged but not added to the list", async () => {
  const fake = medCard({ choice: "__other__", other: "Fakeprofen, extra strength" });
  await proto._logMedication.call(fake);
  assert.deepEqual(fake.calls, [["medication", { name: "Fakeprofen, extra strength" }]]);
});

/* --- v0.0.9: one time format, inline messages, export link ----------- */

const { entrySummary, fmtTime, localizeSummary } = card;
const H12 = { locale: { language: "en-US", time_format: "12", time_zone: "server" }, config: { time_zone: "America/New_York" } };
const H24 = { locale: { language: "en-US", time_format: "24", time_zone: "server" }, config: { time_zone: "America/New_York" } };
const at = new Date("2026-12-09T02:11:00Z"); // 21:11 on Dec 8 in New York

test("times follow the profile's 12- or 24-hour choice", () => {
  assert.match(fmtTime(H12, at), /^9:11\s?PM$/);
  assert.equal(fmtTime(H24, at), "21:11");
});

test("a full entry's summary uses the same clock as the rest of the card", () => {
  const entry = {
    fields: { headache_severity: 6 },
    medications: [{ name: "Fakeprofen", time: "2026-12-08T21:11:00-05:00" }],
    aura_end: "2026-12-08T20:40:00-05:00",
  };
  const text = entrySummary(H12, entry);
  assert.match(text, /^Severity 6\/10; Medication: Fakeprofen 9:11\sPM; Aura ended 8:40\sPM$/);
  assert.ok(!/21:11/.test(text));
  assert.equal(entrySummary(H24, entry), "Severity 6/10; Medication: Fakeprofen 21:11; Aura ended 20:40");
  assert.equal(entrySummary(H12, { fields: {}, medications: [] }), "No severity or medication recorded");
});

test("a listed entry's 24-hour summary times are shown in the user's clock", () => {
  const text = localizeSummary(H12, "Medication: Fakeprofen 21:11, Testprofen 08:05; In progress", "2026-12-08T20:04:00-05:00");
  assert.match(text, /^Medication: Fakeprofen 9:11\sPM, Testprofen 8:05\sAM$/);
  assert.equal(localizeSummary(H24, "Aura ended 21:11", "2026-12-08T20:04:00-05:00"), "Aura ended 21:11");
  // The open attack's onset attribute is UTC: still read in HA's zone.
  assert.match(localizeSummary(H12, "Aura ended 21:11", "2026-12-09T01:04:00+00:00"), /^Aura ended 9:11\sPM$/);
});

function messageCard() {
  const removed = [];
  const fake = Object.assign(Object.create(proto), {
    _message: null,
    _anchor: null,
    shadowRoot: { querySelector: (sel) => (sel === ".message" ? { remove: () => removed.push(sel), classList: { add() {} } } : null) },
  });
  return { fake, removed };
}

test("a message remembers the control it belongs to", () => {
  const { fake } = messageCard();
  fake._anchor = '[data-action="medication"]';
  proto._say.call(fake, "Fakeprofen logged.");
  assert.deepEqual(
    { text: fake._message.text, error: fake._message.error, anchor: fake._message.anchor },
    { text: "Fakeprofen logged.", error: false, anchor: '[data-action="medication"]' },
  );
  proto._say.call(fake, null);
  assert.equal(fake._message, null);
});

test("changing a field clears an old error at once", () => {
  const { fake, removed } = messageCard();
  proto._say.call(fake, "Give each medication a name, or remove it.", true);
  proto._noteControl.call(fake, { id: "hm-name-0", dataset: {} });
  assert.equal(fake._message, null);
  assert.deepEqual(removed, [".message"]);
  assert.equal(fake._anchor, "#hm-name-0");
});

test("the card no longer pins its message over the controls", () => {
  const css = SOURCE.slice(SOURCE.indexOf(".message {"), SOURCE.indexOf(".message {") + 200);
  assert.ok(!/position:\s*(sticky|fixed|absolute)/.test(css));
});

function exportCard(sensorAttrs, pressed = null) {
  return Object.assign(Object.create(proto), {
    _history: { export: pressed },
    _entities: { byKey: { last_export: "sensor.alex_last_export" } },
    _hass: { states: { "sensor.alex_last_export": { state: "2026-12-10T10:00:00+00:00", attributes: sensorAttrs } } },
    _renderAt() {},
  });
}

test("after a reload, the Download link comes back from the Last export sensor", () => {
  const now = new Date("2026-12-10T10:02:00Z");
  const live = { url: "/api/migraine_barometer/export/x?authSig=y", link_expires: "2026-12-10T10:05:00+00:00", rows: 3, file: "a.csv" };
  assert.equal(proto._exportInfo.call(exportCard(live), now).url, live.url);
  // Expired, or the sensor has no link: no download button.
  const later = new Date("2026-12-10T10:06:00Z");
  assert.equal(proto._exportInfo.call(exportCard(live), later), null);
  assert.equal(proto._exportInfo.call(exportCard({ url: null, link_expires: null }), now), null);
});

test("a new card picks the first person in the integration's own order", async () => {
  const hass = {
    callWS: async () => ({ people: [{ attack_entity: "binary_sensor.jordan_attack" }, { attack_entity: "binary_sensor.alex_attack" }] }),
    entities: {},
  };
  assert.deepEqual(await card.MigraineBarometerCard.getStubConfig(hass), { person: "binary_sensor.jordan_attack" });
  const old = { callWS: async () => Promise.reject(new Error("unknown command")), entities: {}, devices: {} };
  assert.deepEqual(await card.MigraineBarometerCard.getStubConfig(old), { person: "" });
});

/* --- v0.0.10: unsaved History changes ---------------------------------- */

function historyCard(draft) {
  return Object.assign(Object.create(proto), {
    _history: { picked: "e1", draft, full: { fields: {} } },
    _typing: { "h-notes": "x" },
    _view: "history",
    _message: null,
    _anchor: null,
    _dialog: null,
    _render() {},
    _update() {},
  });
}

test("leaving History with no changes goes straight back", () => {
  const fake = historyCard({ fields: {} });
  proto._leaveHistory.call(fake);
  assert.equal(fake._view, "main");
  assert.equal(fake._dialog, null);
});

test("leaving History with unsaved changes asks first, calmly", () => {
  const fake = historyCard({ fields: { headache_severity: 4 } });
  proto._leaveHistory.call(fake);
  assert.equal(fake._view, "history");
  assert.equal(fake._dialog.cancel, "Keep editing");
  assert.equal(fake._dialog.confirm, "Discard changes");
  fake._dialog.run();
  assert.equal(fake._view, "main");
  assert.deepEqual(fake._history.draft, { fields: {} });
  assert.deepEqual(fake._typing, {});
});

test("Keep editing re-shows why an invalid draft can't be saved", () => {
  const fake = historyCard({ fields: {}, medications: [{ name: " ", time: "2026-12-08T20:00:00Z" }] });
  proto._leaveHistory.call(fake);
  proto._cancelDialog.call(fake);
  assert.equal(fake._view, "history");
  assert.equal(fake._message.text, "Give each medication a name, or remove it.");
  assert.equal(fake._message.error, true);
  assert.equal(fake._message.anchor, '[data-action="save-changes"]');
});

/* --- v0.0.11: errors are brought into view ------------------------------ */

test("an invalid draft names its first invalid field", () => {
  const result = buildEditRequest("e1", { medications: [{ name: "Fakeprofen" }, { name: " " }, { name: "" }], fields: {} });
  assert.equal(result.field, "hm-name-1");
});

function revealRoot({ field = true, top = 900 } = {}) {
  const log = [];
  const el = (name, rect) => ({
    focus: () => log.push(`focus ${name}`),
    scrollIntoView: (opts) => log.push(`scroll ${name} ${opts.block}`),
    getBoundingClientRect: () => rect,
  });
  const box = el("message", { top, bottom: top + 50 });
  return {
    log,
    root: {
      getElementById: (id) => (field && id === "hm-name-1" ? el(id) : null),
      querySelector: (sel) => (sel === ".message" ? box : null),
    },
  };
}

test("Keep editing on an invalid draft focuses the empty name and scrolls to it, once", () => {
  globalThis.innerHeight = 812;
  const fake = historyCard({ fields: {}, medications: [{ name: "Fakeprofen" }, { name: "" }] });
  proto._leaveHistory.call(fake);
  proto._cancelDialog.call(fake);
  const { root, log } = revealRoot();
  proto._revealError.call(fake, root);
  proto._revealError.call(fake, root); // a later re-render doesn't scroll again
  assert.deepEqual(log, ["focus hm-name-1", "scroll hm-name-1 center"]);
});

test("an error outside the window is scrolled into view; one on screen isn't", () => {
  globalThis.innerHeight = 812;
  const off = { _message: { text: "Nope", error: true, reveal: true } };
  const a = revealRoot({ field: false, top: 1500 });
  proto._revealError.call(off, a.root);
  assert.deepEqual(a.log, ["scroll message center"]);
  const on = { _message: { text: "Nope", error: true, reveal: true } };
  const b = revealRoot({ field: false, top: 300 });
  proto._revealError.call(on, b.root);
  assert.deepEqual(b.log, []);
});

/* --- v0.0.12: redraws keep the page still --------------------------------- */

// A tiny stand-in for the card's shadow root: enough for _render to run.
function fakeRoot() {
  const node = (name) => ({
    name,
    innerHTML: "",
    textContent: "",
    style: {},
    offsetHeight: 3700,
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    insertAdjacentHTML(_where, html) { this.innerHTML = html + this.innerHTML; },
  });
  const root = {
    builds: 0,
    parts: null,
    activeElement: null,
    set innerHTML(_html) {
      this.builds += 1;
      this.parts = {
        card: node("ha-card"), stack: node("stack"), live: node("live"), dialogs: node("dialogs"),
        say: node("say"), alert: node("alert"),
      };
    },
    contains(el) { return Object.values(this.parts || {}).includes(el); },
    querySelector(sel) {
      const p = this.parts || {};
      return {
        "ha-card": p.card, "ha-card > .stack": p.stack, "ha-card > [aria-live]": p.live, ".dialogs": p.dialogs,
        '[data-live="say"]': p.say, '[data-live="alert"]': p.alert,
      }[sel] || null;
    },
  };
  return root;
}

function renderCard() {
  const frames = [];
  globalThis.requestAnimationFrame = (cb) => frames.push(cb);
  globalThis.document = { scrollingElement: { scrollTop: 1800 } };
  const root = fakeRoot();
  const fake = Object.assign(Object.create(proto), {
    shadowRoot: root,
    _config: { person: "" },
    _hass: { states: {}, locale: {} },
    _busy: false,
    _api: true,
    _dialog: null,
    _message: null,
    _frame: null,
  });
  const runFrames = () => {
    while (frames.length) frames.splice(0).forEach((cb) => cb());
  };
  return { fake, root, frames, runFrames };
}

test("a redraw keeps the same ha-card and only replaces what's inside it", () => {
  const { fake, root } = renderCard();
  proto._render.call(fake);
  const card = root.parts.card;
  proto._render.call(fake);
  proto._render.call(fake);
  assert.equal(root.builds, 1);
  assert.equal(root.parts.card, card);
  assert.match(root.parts.stack.innerHTML, /Pick a person/);
});

test("a redraw holds the card's height until it's laid out, and keeps the scroll", () => {
  const { fake, root, runFrames } = renderCard();
  proto._render.call(fake); // the first build has no height yet
  proto._render.call(fake);
  assert.equal(root.parts.stack.style.minHeight, "3700px");
  assert.equal(document.scrollingElement.scrollTop, 1800);
  runFrames();
  assert.equal(root.parts.stack.style.minHeight, "");
});

test("an error's focus and scroll wait two frames, until the redraw is laid out", () => {
  const { fake, runFrames, frames } = renderCard();
  const calls = [];
  fake._revealError = () => calls.push("reveal");
  fake._message = { text: "Give each medication a name, or remove it.", error: true, reveal: true, focus: "hm-name-0" };
  proto._render.call(fake);
  assert.deepEqual(calls, []);
  frames.splice(0).forEach((cb) => cb()); // first frame: not yet
  assert.deepEqual(calls, []);
  runFrames();
  assert.deepEqual(calls, ["reveal"]);
});

/* --- v0.0.13: step messages where the person is looking ------------------- */

function clickCard() {
  const runs = [];
  const fake = Object.assign(Object.create(proto), {
    _busy: false,
    _message: { text: "old", error: false },
    _anchor: null,
    _lastOpenId: "e1",
    _run(_fn, success) { runs.push({ success, anchor: this._anchor }); },
    _call() {},
  });
  const click = (action) =>
    proto._onClick.call(fake, {
      target: { closest: () => ({ disabled: false, getAttribute: () => null, dataset: { action }, id: "" }) },
    });
  return { fake, runs, click };
}

test("Aura ended, Headache eased, No aura and Conclude put their message under Next steps", () => {
  for (const action of ["aura-ended", "eased-now", "eased-slept", "no-aura", "no-aura-undo", "conclude"]) {
    const { runs, click } = clickCard();
    click(action);
    assert.equal(runs[0].anchor, "#steps", action);
  }
  const { runs, click } = clickCard();
  click("eased-now");
  assert.equal(runs[0].success, "Recorded: headache eased.");
});

test("a success message off screen is brought into view too, after layout", () => {
  const { fake } = messageCard();
  proto._say.call(fake, "Attack over recorded.", false, "#steps");
  assert.equal(fake._message.reveal, true);
  assert.equal(fake._message.focus, null);
  globalThis.innerHeight = 812;
  const a = revealRoot({ field: false, top: -200 });
  proto._revealError.call(fake, a.root);
  assert.deepEqual(a.log, ["scroll message center"]);
});

/* --- v0.0.14: every Next steps action confirms ------------------------------ */

test("every Next steps action that changes the attack gives a message", () => {
  const expected = {
    "aura-ended": "Aura end recorded.",
    "eased-now": "Recorded: headache eased.",
    "eased-slept": "Recorded: slept it off.",
    conclude: "Migraine log concluded.",
    "no-aura": "No aura recorded.",
    "no-aura-undo": "Aura step reopened.",
  };
  for (const [action, text] of Object.entries(expected)) {
    const { runs, click } = clickCard();
    click(action);
    assert.equal(runs[0].success, text, action);
    assert.equal(runs[0].anchor, "#steps", action);
  }
  for (const [step, text] of [["aura", "Aura end cleared."], ["end", "Headache eased time cleared."]]) {
    const runs = [];
    const fake = Object.assign(Object.create(proto), {
      _busy: false,
      _message: null,
      _anchor: null,
      _lastOpenId: "e1",
      _run(_fn, success) { runs.push({ success, anchor: this._anchor }); },
    });
    proto._onClick.call(fake, {
      target: { closest: () => ({ disabled: false, getAttribute: () => null, dataset: { action: "step-clear", step }, id: "" }) },
    });
    assert.deepEqual(runs, [{ success: text, anchor: "#steps" }]);
  }
});

/* --- v0.0.15: attacks saved before they were closed out --------------------- */

const HOUR = 3600 * 1000;
const FIELDS_END = [
  { key: "end_time", group: "core", kind: "time" },
  { key: "headache_severity", group: "basics", kind: "number", min: 0, max: 10, step: 1 },
  { key: "notes", group: "basics", kind: "text", max_length: 2000 },
  { key: "aura_side", group: "aura", kind: "select", options: ["left", "right", "both", "none"] },
];

function savedEntry(hoursAgo, fields = {}) {
  return {
    entry_id: "s1",
    status: "saved",
    onset: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
    aura_end: null,
    medications: [{ name: "Fakeprofen", time: new Date(Date.now() - (hoursAgo - 1) * HOUR).toISOString() }],
    fields,
    summary: "Medication: Fakeprofen 07:10",
  };
}

function idleCard(unfinished, { open = false } = {}) {
  return Object.assign(Object.create(proto), {
    _config: { person: "binary_sensor.alex_attack" },
    _hass: {
      locale: { language: "en-US", time_format: "12" },
      config: {},
      states: { "binary_sensor.alex_attack": { state: open ? "on" : "off", attributes: {} } },
    },
    _entities: { name: "Alex", byKey: {} },
    _person: { fields: FIELDS_END, medications: ["Fakeprofen"] },
    _unfinished: unfinished,
    _busy: false,
    _api: true,
    _renderAt() {},
  });
}

test("a saved attack with no end time, under 72 hours old, turns the big button amber", () => {
  const html = proto._renderIdle.call(idleCard(savedEntry(5)));
  assert.match(html, /class="start progress" data-action="finish" data-entry="s1"/);
  assert.ok(html.includes("Migraine in progress"));
  assert.ok(html.includes("Tap to add more information"));
  assert.match(html, /Started /);
  assert.ok(html.includes('data-action="ask-start-new"'));
  assert.ok(!html.includes("I'm having a migraine"));
});

test("after 72 hours, or once it has an end time, the main screen is back to normal", () => {
  for (const entry of [savedEntry(73), savedEntry(5, { end_time: new Date().toISOString() })]) {
    const html = proto._renderIdle.call(idleCard(entry));
    assert.ok(html.includes("I'm having a migraine"));
    assert.ok(!html.includes("Migraine in progress"));
  }
});

test("an open attack still takes over: no amber button while one is open", () => {
  assert.equal(Object.getOwnPropertyDescriptor(proto, "_unfinishedNow").get.call(idleCard(savedEntry(5), { open: true })), null);
});

test("the in-progress amber is readable (at least 4.5:1)", () => {
  const progress = /--mb-progress:\s*(#[0-9A-Fa-f]{6})/.exec(SOURCE)[1];
  const onProgress = /--mb-on-progress:\s*(#[0-9A-Fa-f]{6})/.exec(SOURCE)[1];
  assert.ok(contrast(progress, onProgress) >= 4.5, `${contrast(progress, onProgress)}`);
});

function finishCard(entry = savedEntry(5)) {
  const calls = [];
  const fake = Object.assign(idleCard(entry), {
    _view: "finish",
    _finish: { id: entry.entry_id, entry, from: "main" },
    _history: emptyHistoryLike(),
    _med: { choice: "Fakeprofen", other: "", time: null, follow: true, remember: true },
    _stepValue: "",
    _stepEdit: null,
    _typing: {},
    _openSections: new Set(),
    _api: true,
    _anchor: null,
    _message: null,
    async _call(service, data) {
      calls.push([service, data]);
      return {};
    },
    async _run(fn) {
      await fn();
    },
    _render() {},
  });
  return { fake, calls };
}

function emptyHistoryLike() {
  return { full: null, draft: { fields: {} } };
}

async function clickOn(fake, dataset) {
  proto._onClick.call(fake, {
    target: { closest: () => ({ disabled: false, getAttribute: () => null, dataset, id: "" }) },
  });
  await new Promise((r) => setTimeout(r, 0));
}

test("the Finish screen shows the attack screen with Next steps, ending in Done", () => {
  const { fake } = finishCard();
  const html = proto._renderFinish.call(fake);
  assert.ok(html.includes('id="steps"'));
  assert.ok(html.includes('data-action="eased-now"'));
  assert.ok(html.includes("Aura ended now"));
  assert.ok(html.includes('data-action="finish-done"'));
  assert.ok(!html.includes('data-action="ask-discard"'));
  assert.ok(html.includes(">In progress</span>"));
  assert.ok(html.includes("Took medication"));
  assert.ok(html.includes('id="f-notes"'));
});

test("Next steps on a saved attack change it with edit_entry", async () => {
  for (const [dataset, key] of [
    [{ action: "eased-now" }, "end_time"],
    [{ action: "aura-ended" }, "aura_end"],
  ]) {
    const { fake, calls } = finishCard();
    await clickOn(fake, dataset);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "edit_entry");
    assert.equal(calls[0][1].entry_id, "s1");
    assert.ok(parseTimeOk(calls[0][1][key]), key);
  }
  const { fake, calls } = finishCard();
  await clickOn(fake, { action: "no-aura" });
  assert.deepEqual(calls, [["edit_entry", { entry_id: "s1", aura_side: "none" }]]);
});

function parseTimeOk(value) {
  return typeof value === "string" && !Number.isNaN(new Date(value).getTime());
}

test("an earlier time on the Finish screen goes to edit_entry too", async () => {
  const { fake, calls } = finishCard();
  fake._stepValue = toInput(new Date(Date.now() - HOUR), undefined);
  proto._saveStep.call(fake, "end");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls[0][0], "edit_entry");
  assert.ok(parseTimeOk(calls[0][1].end_time));
});

test("a dose on the Finish screen is added to the attack's medication list", async () => {
  const { fake, calls } = finishCard();
  proto._logMedication.call(fake);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls[0][0], "edit_entry");
  const meds = calls[0][1].medications;
  assert.equal(meds.length, 2);
  assert.equal(meds[0].name, "Fakeprofen");
  assert.equal(meds[1].name, "Fakeprofen");
  assert.ok(parseTimeOk(meds[1].time));
});

test("a field on the Finish screen is saved with edit_entry, and cleared with clear", async () => {
  const { fake, calls } = finishCard();
  proto._setField.call(fake, "f", "headache_severity", 6);
  await new Promise((r) => setTimeout(r, 0));
  proto._setField.call(fake, "f", "headache_severity", null);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls, [
    ["edit_entry", { entry_id: "s1", headache_severity: 6 }],
    ["edit_entry", { entry_id: "s1", clear: ["headache_severity"] }],
  ]);
});

test("before 0.0.30, starting a new attack asks once: headache eased now, or leave it", async () => {
  const { fake, calls } = finishCard();
  fake._view = "main";
  fake._ask = (dialog) => {
    fake._dialog = dialog;
  };
  proto._askStartNew.call(fake);
  assert.match(fake._dialog.text, /no time for when the headache eased/);
  assert.equal(fake._dialog.alt.label, "Leave it, start new");
  assert.equal(fake._dialog.confirm, "Headache eased now, start new");
  await fake._dialog.run();
  assert.equal(calls[0][0], "edit_entry");
  assert.ok(parseTimeOk(calls[0][1].end_time));
  assert.equal(calls[1][0], "start");
});

test("History marks an attack whose log is still open as In progress", () => {
  const fake = Object.assign(Object.create(proto), { _hass: {}, _endKnown: new Map([["a", false], ["b", true]]) });
  assert.equal(proto._notFinished.call(fake, { entry_id: "a" }), true);
  assert.equal(proto._notFinished.call(fake, { entry_id: "b" }), false);
  assert.equal(proto._notFinished.call(fake, { entry_id: "c" }), false); // not known yet
  // If the integration ever lists end_time, that's used directly.
  assert.equal(proto._notFinished.call(fake, { entry_id: "c", end_time: null }), true);
});

/* --- v0.0.15: second doses and the renamed last step ------------------------- */

const { agoText } = card;

test("how long ago a dose was is short and plain", () => {
  const now = new Date("2026-12-11T09:10:00Z");
  const at = (min) => new Date(now - min * 60000);
  assert.equal(agoText(at(0), now), "just now");
  assert.equal(agoText(at(25), now), "25 min ago");
  assert.equal(agoText(at(60), now), "1 h ago");
  assert.equal(agoText(at(125), now), "2 h 5 min ago");
});

test("the doses so far show their time and how long ago, on both attack screens", () => {
  const { fake } = finishCard(savedEntry(3));
  const html = proto._renderFinish.call(fake);
  assert.match(html, /aria-label="Taken so far"/);
  assert.match(html, /Fakeprofen · [^<]*<span class="ago" data-time="[^"]+">\(2 h ago\)<\/span>/);
});

test("the time-ago text keeps up without a redraw", () => {
  const span = { dataset: { time: new Date(Date.now() - 65 * 60000).toISOString() }, textContent: "(1 h ago)" };
  const fake = Object.assign(Object.create(proto), {
    shadowRoot: { querySelectorAll: () => [span], getElementById: () => null },
    _view: "main",
    _config: { person: "x" },
    _hass: { states: {} },
    _med: { follow: true },
  });
  proto._onTick.call(fake);
  assert.equal(span.textContent, "(1 h 5 min ago)");
});

test("Taken at keeps following the clock on the Finish screen too", () => {
  const input = { value: "", max: "" };
  const fake = Object.assign(Object.create(proto), {
    shadowRoot: { querySelectorAll: () => [], getElementById: () => input, activeElement: null },
    _view: "finish",
    _config: { person: "x" },
    _hass: { states: {}, locale: {} },
    _med: { follow: true },
  });
  proto._onTick.call(fake);
  assert.match(input.value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
});

test("after a dose, the picker and Taken at are ready for the next one", async () => {
  const { fake } = finishCard();
  fake._med = { choice: "Fakeprofen", other: "", time: new Date(Date.now() - 600000), follow: false, remember: true };
  proto._logMedication.call(fake);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(fake._med, { choice: "", other: "", time: null, follow: true, remember: true });
});

test("the last step is Conclude migraine log, with Done for now beside it; no bare Save", () => {
  const open = stepsCard(FIELDS_026, { fields: {} })._renderSteps({}, null);
  assert.ok(open.includes('data-action="conclude"'));
  assert.ok(open.includes(">Conclude migraine log</button>"));
  assert.ok(open.includes('data-action="save-later"'));
  assert.ok(open.includes(">Done for now</button>"));
  assert.ok(!/>Save<\/button>/.test(open));
  assert.ok(!/Finish attack|Attack over/.test(open));
  // A saved attack before 0.0.30 can't be concluded: Done for now only.
  const { fake } = finishCard();
  const html = proto._renderFinish.call(fake);
  assert.ok(!html.includes('data-action="conclude"'));
  assert.ok(html.includes('data-action="finish-done" >Done for now</button>'));
});

test("once the headache has eased, the heading says to conclude the log when ready", () => {
  const entry = savedEntry(3, { end_time: new Date(Date.now() - HOUR).toISOString() });
  const { fake } = finishCard(entry);
  assert.match(proto._renderFinish.call(fake), /Headache eased at [^<]+ — conclude the log when you're ready/);
});

/* --- v0.0.16: Headache eased, Conclude, check-ins, add_dose (integration 0.0.30) --- */

const { checkInKind, checkInLine } = card;
const SERVICES_030 = { migraine_barometer: { conclude: {}, check_in: {}, add_dose: {}, edit_entry: {} } };
function with030(fake) {
  fake._hass = { ...fake._hass, services: SERVICES_030 };
  return fake;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("with Conclude, the amber button stays until the log is concluded, not until the headache eases", () => {
  const eased = savedEntry(5, { end_time: new Date().toISOString() });
  assert.ok(proto._renderIdle.call(with030(idleCard(eased))).includes("Migraine in progress"));
  const concluded = { ...eased, concluded_at: new Date().toISOString() };
  assert.ok(!proto._renderIdle.call(with030(idleCard(concluded))).includes("Migraine in progress"));
});

test("Conclude migraine log on a saved attack calls conclude, then goes back", async () => {
  const { fake, calls } = finishCard();
  with030(fake);
  let closed = false;
  fake._closeFinish = () => {
    closed = true;
  };
  await clickOn(fake, { action: "conclude" });
  assert.deepEqual(calls, [["conclude", undefined]]); // the current log: no entry ID
  assert.ok(closed);
});

test("Conclude migraine log on the open attack calls conclude for it", async () => {
  const calls = [];
  const fake = with030(
    Object.assign(Object.create(proto), {
      _hass: { states: {} },
      _view: "main",
      _lastOpenId: "e1",
      _busy: false,
      async _call(service, data) {
        calls.push([service, data]);
      },
      async _run(fn) {
        await fn();
      },
    }),
  );
  await clickOn(fake, { action: "conclude" });
  assert.deepEqual(calls, [["conclude", undefined]]);
});

test("starting a new attack offers to conclude the earlier log first", async () => {
  const { fake, calls } = finishCard();
  with030(fake);
  fake._view = "main";
  fake._ask = (dialog) => {
    fake._dialog = dialog;
  };
  proto._askStartNew.call(fake);
  assert.equal(fake._dialog.title, "Conclude the earlier log first?");
  assert.equal(fake._dialog.confirm, "Conclude and start");
  assert.equal(fake._dialog.alt.label, "Start anyway");
  await fake._dialog.run();
  assert.deepEqual(calls, [["conclude", undefined], ["start", undefined]]);
  calls.length = 0;
  await fake._dialog.alt.run();
  assert.deepEqual(calls.map((c) => c[0]), ["start"]);
});

test("Headache eased records how: now, slept it off, or an earlier time", async () => {
  for (const [action, source] of [["eased-now", "user"], ["eased-slept", "slept_it_off"]]) {
    const { fake, calls } = finishCard();
    with030(fake);
    await clickOn(fake, { action });
    assert.equal(calls[0][0], "edit_entry");
    assert.equal(calls[0][1].end_time_source, source);
    assert.ok(parseTimeOk(calls[0][1].end_time));
  }
  const { fake, calls } = finishCard();
  with030(fake);
  fake._stepValue = toInput(new Date(Date.now() - HOUR), undefined);
  proto._saveStep.call(fake, "end");
  await tick();
  assert.equal(calls[0][1].end_time_source, "user");
  // Before 0.0.30 no source is sent (the integration wouldn't know it).
  const old = finishCard();
  await clickOn(old.fake, { action: "eased-now" });
  assert.ok(!("end_time_source" in old.calls[0][1]));
});

test("Slept it off is offered only once the integration knows it", () => {
  const html = (fake) => proto._renderFinish.call(fake);
  assert.ok(!html(finishCard().fake).includes("Slept it off"));
  assert.ok(html(with030(finishCard().fake)).includes("Slept it off"));
});

test("a headache eased from a check-in or by sleeping says so", () => {
  const entry = { ...savedEntry(3, { end_time: new Date(Date.now() - HOUR).toISOString() }), end_time_source: "slept_it_off" };
  const html = proto._renderFinish.call(with030(finishCard(entry).fake));
  assert.match(html, /At [^<]+ · Slept it off/);
});

test("a dose on a saved attack uses add_dose when the integration has it", async () => {
  const { fake, calls } = finishCard();
  with030(fake);
  proto._logMedication.call(fake);
  await tick();
  assert.deepEqual(calls, [["add_dose", { name: "Fakeprofen" }]]);
});

function checkInCard(due, extra = {}) {
  const { fake, calls } = finishCard();
  with030(fake);
  Object.assign(fake, {
    _person: { fields: FIELDS_END, medications: ["Fakeprofen"], check_in_due: due },
    _checkIn: { pain: "", function: "", back: "", note: "" },
    _checkInManual: false,
    ...extra,
  });
  return { fake, calls };
}

test("a due check-in shows its prompt with one-tap answers; Send waits for both", () => {
  const due = { kind: "two_hour", due_at: new Date(Date.now() - 60000).toISOString(), entry_id: "s1" };
  const { fake } = checkInCard(due);
  let html = proto._renderCheckInArea.call(fake);
  assert.ok(html.includes("2-hour check-in"));
  for (const label of ["None", "Mild", "Moderate", "Severe", "Normal", "Slowed down", "Need to lie down"]) {
    assert.ok(html.includes(`<span>${label}</span>`), label);
  }
  assert.ok(!html.includes("Back to normal?"));
  assert.match(html, /data-action="check-in-send" disabled/);
  fake._checkIn = { pain: "mild", function: "slowed", back: "", note: "" };
  html = proto._renderCheckInArea.call(fake);
  assert.doesNotMatch(html, /data-action="check-in-send" disabled/);
});

test("the next-day check-in also asks Back to normal?, with an optional note", () => {
  const due = { kind: "next_day", due_at: new Date(Date.now() - 60000).toISOString() };
  const { fake } = checkInCard(due);
  const html = proto._renderCheckInArea.call(fake);
  assert.ok(html.includes("Next-day check-in"));
  assert.ok(html.includes("Back to normal?"));
  assert.ok(html.includes('id="ci-note"'));
  assert.ok(html.includes("<span>Mostly</span>"));
});

test("check-in titles cover the after-dose kind", () => {
  assert.equal(checkInKind("after_dose"), "after_dose");
  assert.equal(checkInKind("2-hour"), "two_hour");
  assert.equal(checkInKind("something else"), "manual");
  const due = { kind: "after_dose", due_at: new Date(Date.now() - 60000).toISOString() };
  assert.ok(proto._renderCheckInArea.call(checkInCard(due).fake).includes("Check-in after your last dose"));
});

test("a check-in moved to the end of quiet hours says when it's coming", () => {
  const at = new Date(Date.now() + 24 * HOUR);
  at.setHours(7, 0, 0, 0);
  const { fake } = checkInCard(null);
  Object.assign(fake._person, { quiet_end: "07:00", next_check_in: { kind: "after_dose", due_at: at.toISOString() } });
  const html = proto._renderCheckInArea.call(fake);
  assert.match(html, /Next check-in [^<]+ \(after quiet hours\)/);
  assert.ok(!html.includes("check-in-send"));
  // Any other time: just when.
  at.setHours(9, 30);
  fake._person.next_check_in.due_at = at.toISOString();
  assert.doesNotMatch(proto._renderCheckInArea.call(fake), /quiet hours/);
});

test("conclude and add_dose are only offered for the person's current log", async () => {
  const { fake, calls } = finishCard();
  with030(fake);
  fake._person.current_entry_id = "newer";
  assert.ok(!proto._renderFinish.call(fake).includes('data-action="conclude"'));
  proto._logMedication.call(fake);
  await tick();
  assert.equal(calls[0][0], "edit_entry"); // not add_dose, which would go to the newer log
});

test("without the integration's check-ins, nothing about them shows", () => {
  const { fake } = finishCard();
  fake._person.check_in_due = { kind: "two_hour", due_at: new Date().toISOString() };
  assert.equal(proto._renderCheckInArea.call(fake), "");
  assert.ok(!proto._renderFinish.call(fake).includes("Check in now"));
});

test("Send calls check_in with the answers and the entry", async () => {
  const due = { kind: "next_day", due_at: new Date(Date.now() - 60000).toISOString(), entry_id: "s1" };
  const { fake, calls } = checkInCard(due);
  fake._refreshPerson = async () => {};
  fake._checkIn = { pain: "none", function: "normal", back: "mostly", note: "  Tired  " };
  proto._sendCheckIn.call(fake);
  await tick();
  assert.deepEqual(calls, [
    ["check_in", { pain: "none", function: "normal", kind: "next_day", back_to_normal: "mostly", note: "Tired" }],
  ]);
  assert.deepEqual(fake._checkIn, { pain: "", function: "", back: "", note: "" });
});

test("Check in now shows on the in-progress screen and opens a manual check-in", () => {
  const { fake } = checkInCard(null);
  assert.ok(proto._renderFinish.call(fake).includes('data-action="check-in-manual"'));
  fake._checkInManual = true;
  const html = proto._renderCheckInArea.call(fake);
  assert.ok(html.includes('data-action="check-in-cancel"'));
});

test("past check-ins read as a short timeline, including the next-day answer", () => {
  const onset = new Date("2026-12-10T07:00:00Z");
  assert.equal(
    checkInLine({ kind: "two_hour", time: "2026-12-10T09:00:00Z", pain: "mild", function: "slowed" }, onset),
    "2 h · Mild · Slowed down",
  );
  assert.equal(
    checkInLine({ kind: "next_day", time: "2026-12-11T08:00:00Z", pain: "none", function: "normal", back_to_normal: "mostly" }, onset),
    "Next day · None · Normal · Back to normal: Mostly",
  );
  const entry = { onset: onset.toISOString(), checkins: [{ kind: "two_hour", time: "2026-12-10T09:30:00Z", pain: "moderate", function: "lie_down", note: "Dark room" }] };
  const html = proto._renderCheckIns.call({}, entry);
  assert.ok(html.includes("2 h 30 min · Moderate · Need to lie down"));
  assert.ok(html.includes("Dark room"));
});

/* --- v0.0.18: message placement ------------------------------------------- */

function placeRoot({ history = true, anchor = null } = {}) {
  const log = [];
  const at = (name) => ({ name, closest: () => null, insertAdjacentHTML: (where, html) => log.push([name, where, html]) });
  const historyButton = history ? at("history") : null;
  const anchorEl = anchor ? at("anchor") : null;
  const stack = {
    querySelector: (sel) => (sel === '[data-action="history"]' ? historyButton : null),
    insertAdjacentHTML: (where, html) => log.push(["stack", where, html]),
  };
  const root = { querySelector: (sel) => (sel === "ha-card > .stack" ? stack : sel === anchor ? anchorEl : null) };
  return { root, log };
}

function placeCard(props) {
  return Object.assign(Object.create(proto), { _view: "main", _config: { person: "x" }, _hass: { states: {} }, _entities: null }, props);
}

test("on the main screen a message goes right under History, in the flow", () => {
  for (const error of [false, true]) {
    const fake = placeCard({ _message: { text: "Saved — add more any time.", error, anchor: "#steps" } });
    Object.defineProperty(fake, "_isOpen", { get: () => false });
    const { root, log } = placeRoot({ anchor: "#steps" });
    proto._placeMessage.call(fake, root);
    assert.equal(log.length, 1);
    assert.equal(log[0][0], "history");
    assert.equal(log[0][1], "afterend");
    assert.equal(fake._message.main, true);
    assert.ok(!/role=/.test(log[0][2]), "the live regions announce it, not the box");
  }
});

test("on a long screen a message goes by the control that was tapped", () => {
  const fake = placeCard({ _message: { text: "Aura end recorded.", error: false, anchor: "#steps" } });
  Object.defineProperty(fake, "_isOpen", { get: () => true });
  const { root, log } = placeRoot({ anchor: "#steps" });
  proto._placeMessage.call(fake, root);
  assert.deepEqual(log.map((l) => l.slice(0, 2)), [["anchor", "afterend"]]);
  assert.equal(fake._message.main, false);
});

test("no message, no space: nothing is placed and nothing is hidden-but-kept", () => {
  const fake = placeCard({ _message: null });
  const { root, log } = placeRoot();
  proto._placeMessage.call(fake, root);
  assert.deepEqual(log, []);
  assert.ok(!SOURCE.includes("faded"));
  assert.ok(!/\.message[^{]*\{[^}]*visibility:\s*hidden/.test(SOURCE));
});

function timedCard(message) {
  const removed = [];
  const box = {
    offsetHeight: 48, style: {}, parentElement: null,
    getBoundingClientRect: () => ({ top: 300, bottom: 348, height: 48 }),
    remove: () => removed.push("box"),
  };
  const fake = Object.assign(Object.create(proto), {
    _message: message,
    _touch: { down: false, at: 0 },
    shadowRoot: { querySelector: (sel) => (sel === ".message" ? box : null) },
  });
  return { fake, box, removed };
}

test("a success on a long screen closes after 10 seconds; on the main screen it stays", () => {
  const timers = [];
  const realSet = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => timers.push(ms);
  try {
    const fake = Object.assign(Object.create(proto), { _message: null });
    proto._say.call(fake, "Aura end recorded.", false, "#steps");
    assert.deepEqual(timers, [10000]);
    proto._say.call(fake, "Can't save.", true, "#steps");
    assert.deepEqual(timers, [10000], "errors have no timer");
  } finally {
    globalThis.setTimeout = realSet;
  }
  const main = { text: "Saved.", error: false, main: true };
  const a = timedCard(main);
  proto._closeMessage.call(a.fake, main);
  assert.equal(a.fake._message, main);
  assert.deepEqual(a.removed, []);
});

test("closing waits while a finger is on the card, and honours reduced motion", () => {
  const realSet = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (fn, ms) => timers.push(ms);
  globalThis.matchMedia = (q) => ({ matches: q.includes("reduce") });
  try {
    const m = { text: "Aura end recorded.", error: false, main: false };
    const a = timedCard(m);
    a.fake._touch = { down: true, at: Date.now() };
    proto._closeMessage.call(a.fake, m);
    assert.equal(a.fake._message, m, "still there while touched");
    assert.deepEqual(timers, [1500]);
    a.fake._touch = { down: false, at: 0 };
    proto._closeMessage.call(a.fake, m);
    assert.equal(a.fake._message, null);
    assert.deepEqual(a.removed, ["box"], "reduced motion: removed without animating");
  } finally {
    globalThis.setTimeout = realSet;
    delete globalThis.matchMedia;
  }
});

test("a closing message above the window keeps the page still", () => {
  globalThis.document = { scrollingElement: { scrollTop: 900 } };
  const m = { text: "Aura end recorded.", error: false, main: false };
  const a = timedCard(m);
  a.box.getBoundingClientRect = () => ({ top: -100, bottom: -52, height: 48 });
  proto._closeMessage.call(a.fake, m);
  assert.deepEqual(a.removed, ["box"]);
  assert.equal(document.scrollingElement.scrollTop, 852);
});

test("a message is announced through live regions that already exist", () => {
  const { fake, root, runFrames } = renderCard();
  proto._render.call(fake);
  assert.equal(root.parts.say.textContent, "");
  fake._message = { text: "Saved.", error: false, announce: true };
  proto._render.call(fake);
  assert.equal(root.parts.say.textContent, "", "text is set a frame later");
  runFrames();
  assert.equal(root.parts.say.textContent, "Saved.");
  fake._message = { text: "Can't save.", error: true, announce: true };
  proto._render.call(fake);
  runFrames();
  assert.equal(root.parts.alert.textContent, "Can't save.");
  assert.equal(root.parts.say.textContent, "");
  assert.ok(SOURCE.includes('role="alert" data-live="alert"'));
});

test("History's end-time label says Headache eased", () => {
  assert.ok(SOURCE.includes('end_time: ["Headache eased"'));
  assert.ok(!SOURCE.includes("Attack ended"));
});

/* --- v0.0.19: success outline, green Done for now --------------------------- */

function rule(selector) {
  const start = SOURCE.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, selector);
  return SOURCE.slice(start, SOURCE.indexOf("}", start));
}

test("a success has the same amber outline as the current Next steps window", () => {
  const step = rule(".step.current");
  const message = rule(".message");
  assert.match(step, /border: 2px solid var\(--mb-ready\)/);
  assert.match(message, /border: 2px solid var\(--mb-ready\)/);
  assert.match(SOURCE, /\.step \{[^}]*border-radius: var\(--mb-radius\)/);
  assert.match(message, /border-radius: var\(--mb-radius\)/);
});

test("an error differs from a success by more than colour", () => {
  const error = rule(".message.error");
  assert.match(error, /border-color: var\(--mb-error\)/);
  assert.match(error, /border-left-width: 8px/);
  assert.match(error, /font-weight: 600/);
  assert.match(SOURCE, /\.message\.error::before \{ content: "⚠/);
});

test("Done for now has a green outline with 3:1 contrast in light, dark and Calm", () => {
  const green = SOURCE.match(/--mb-later: (#[0-9A-Fa-f]{6});/)[1];
  for (const card of ["#ffffff", "#1c1c1c", "#1F3A5F"]) assert.ok(contrast(green, card) >= 3, `${green} on ${card}`);
  const later = rule("button.later");
  assert.match(later, /background: transparent/);
  assert.match(later, /border-color: var\(--mb-later\)/);
  assert.ok(!/border-width|padding|min-height/.test(later), "the button keeps its size");
  assert.match(SOURCE, /<button class="\$\{laterClass\}" data-action="\$\{later\}" \$\{busy\}>Done for now<\/button>/);
  assert.equal((SOURCE.match(/>Done for now</g) || []).length, 1, "the only Done for now button");
  // The focus ring is the accent colour, outside the button, with a gap.
  assert.match(SOURCE, /:focus-visible \{ outline: 3px solid var\(--mb-accent\); outline-offset: 2px; \}/);
});

/* --- v0.0.20: Done for now steps back when Conclude is the next step ------- */

test("Done for now loses its green outline only while Conclude is the highlighted step", () => {
  assert.match(SOURCE, /const laterClass = isCurrent && canConclude \? "" : "later";/);
  // The ordinary button and the green one have the same box: only colours differ.
  const later = rule("button.later");
  assert.ok(!/border-width|padding|min-height|font-size/.test(later));
});

/* --- v0.0.21: Send and conclude from a check-in ---------------------------- */

function offerCard({ pain = "none", fn = "normal", back = "", has = ["check_in", "conclude"], due = null, current = "e1", calls = [], fail = {} } = {}) {
  const fake = Object.create(proto);
  Object.defineProperty(fake, "_isOpen", { get: () => false });
  Object.assign(fake, {
    _config: { person: "binary_sensor.alex" },
    _busy: false,
    _message: null,
    _anchor: null,
    _view: "main",
    _api: true,
    _checkIn: { pain, function: fn, back, note: back ? "Synthetic note" : "" },
    _checkInManual: !due,
    _person: { current_entry_id: current, check_in_due: due },
    _finish: null,
    _has: (service) => has.includes(service),
    _ctx: () => ({ finish: false, id: current }),
    _render() {},
    _update() {},
    _refreshPerson: async () => calls.push("refresh"),
    _call: async (service, data) => {
      calls.push(service === "check_in" ? `check_in:${JSON.stringify(data)}` : service);
      if (fail[service]) throw new Error(fail[service]);
    },
  });
  return { fake, calls };
}

async function settleAll() {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
}

function withQuietTimers(fn) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = () => 0;
  return Promise.resolve(fn()).finally(() => {
    globalThis.setTimeout = real;
  });
}

test("the conclude offer shows only for pain None and function Normal", () => {
  const offerFor = (opts) => {
    const { fake } = offerCard(opts);
    return proto._renderCheckIn.call(fake, opts.kind || "manual").includes('data-action="check-in-conclude"');
  };
  assert.equal(offerFor({}), true);
  assert.equal(offerFor({ pain: "mild" }), false);
  assert.equal(offerFor({ fn: "slowed" }), false);
  assert.equal(offerFor({ pain: "" }), false);
  for (const kind of ["two_hour", "after_dose", "manual"]) {
    assert.equal(offerFor({ kind, due: { kind, entry_id: "e1", due_at: "2026-03-01T10:00:00Z" } }), true, kind);
  }
  assert.equal(offerFor({ has: ["check_in"] }), false, "no conclude action");
  assert.equal(offerFor({ current: null }), false, "no log to conclude");
  assert.equal(offerFor({ kind: "two_hour", due: { kind: "two_hour", entry_id: "e0", due_at: "2026-03-01T10:00:00Z" } }), false, "different logs");
});

test("the offer sits below Send and Cancel, as an ordinary full-width button", () => {
  const { fake } = offerCard();
  const html = proto._renderCheckIn.call(fake, "manual");
  assert.ok(html.indexOf('data-action="check-in-cancel"') < html.indexOf('id="ci-offer"'));
  assert.match(html, /<p>Would you like to conclude this migraine log\?<\/p>\s*<button class="block" data-action="check-in-conclude" >Send and conclude<\/button>/);
  assert.match(html, /<button class="primary" data-action="check-in-send" >Send<\/button>/);
  assert.match(SOURCE, /button\.block \{ width: 100%; \}/);
});

test("next-day: the offer waits for 'back to normal', and goes for 'Not yet'", () => {
  const due = { kind: "next_day", entry_id: "e1", due_at: "2026-03-02T09:00:00Z" };
  const render = (back) => {
    const { fake } = offerCard({ back, due });
    fake._checkInState = () => ({ due: true, next: due });
    return proto._renderCheckIn.call(fake, "next_day");
  };
  assert.match(render(""), /data-action="check-in-conclude" disabled>/);
  assert.match(render("yes"), /data-action="check-in-conclude" >/);
  assert.match(render("mostly"), /data-action="check-in-conclude" >/);
  assert.ok(!render("not_yet").includes("check-in-conclude"));
});

test("Send and conclude: check-in first (with note and back to normal), then conclude", () =>
  withQuietTimers(async () => {
    const due = { kind: "next_day", entry_id: "e1", due_at: "2026-03-02T09:00:00Z" };
    const { fake, calls } = offerCard({ back: "yes", due });
    fake._checkInState = () => ({ due: true, next: due });
    proto._sendCheckInAndConclude.call(fake);
    await settleAll();
    assert.deepEqual(calls, [
      'check_in:{"pain":"none","function":"normal","kind":"next_day","back_to_normal":"yes","note":"Synthetic note"}',
      "refresh",
      "conclude",
    ]);
    assert.equal(fake._message.text, "Check-in sent. Migraine log concluded.");
    assert.equal(fake._message.error, false);
    assert.equal(fake._checkIn.pain, "");
  }));

test("Send and conclude: a failed check-in concludes nothing and keeps the answers", () =>
  withQuietTimers(async () => {
    const { fake, calls } = offerCard({ fail: { check_in: "Offline." } });
    proto._sendCheckInAndConclude.call(fake);
    await settleAll();
    assert.ok(!calls.includes("conclude"));
    assert.equal(fake._message.text, "Offline.");
    assert.equal(fake._message.error, true);
    assert.equal(fake._checkIn.pain, "none");
    assert.equal(fake._checkIn.function, "normal");
  }));

test("Send and conclude: check-in sent but conclude fails: answers cleared, said plainly", () =>
  withQuietTimers(async () => {
    const { fake, calls } = offerCard({ fail: { conclude: "Not loaded." } });
    proto._sendCheckInAndConclude.call(fake);
    await settleAll();
    assert.deepEqual(calls.map((c) => c.split(":")[0]), ["check_in", "refresh", "conclude"]);
    assert.equal(fake._message.text, "Check-in sent, but the migraine log isn't concluded: Not loaded.");
    assert.equal(fake._message.error, true);
    assert.equal(fake._checkIn.pain, "", "can't be sent twice");
  }));

test("Send and conclude: a double tap sends once", () =>
  withQuietTimers(async () => {
    const { fake, calls } = offerCard();
    proto._sendCheckInAndConclude.call(fake);
    proto._sendCheckInAndConclude.call(fake);
    await settleAll();
    assert.equal(calls.filter((c) => c.startsWith("check_in")).length, 1);
    assert.equal(calls.filter((c) => c === "conclude").length, 1);
  }));

test("Conclude and Send and conclude share the same conclude work", () => {
  assert.match(SOURCE, /this\._run\(\(\) => this\._concludeWork\(\), "Migraine log concluded\."\);/);
  assert.match(SOURCE, /await this\._checkInWork\(\);\s*try \{\s*await this\._concludeWork\(\);/);
  assert.match(SOURCE, /this\._run\(\(\) => this\._checkInWork\(\), "Check-in sent\. Thank you\."\);/);
});

test("the offer is announced once, politely, when it appears", () => {
  assert.match(SOURCE, /if \(offerShown && !this\._offerWas && !this\._busy\)/);
  assert.match(SOURCE, /shell\.live\.textContent = "You can also conclude this migraine log: Send and conclude is below Send\.";/);
});

/* --- v0.0.22: recovering after a restart, and other release fixes ----------- */

const ALEX = { attack_entity: "binary_sensor.alex_attack", device_id: "dA", current_entry_id: null, fields: [] };
const emptyHistoryFake = () => ({ stale: false, loaded: false, entries: [], draft: null });

function apiCard({ answers, state = "RUNNING" }) {
  const calls = [];
  const timers = [];
  const listeners = {};
  const fake = Object.create(proto);
  Object.defineProperty(fake, "_isOpen", { get: () => false });
  Object.defineProperty(fake, "isConnected", { get: () => true, configurable: true });
  Object.assign(fake, {
    _config: { person: "binary_sensor.alex_attack" },
    _api: null,
    _apiTry: 0,
    _apiTimer: null,
    _subRetryAt: 0,
    _subTry: 0,
    _view: "main",
    _update() {},
    _render() {},
    _loadUnfinished() { calls.push("unfinished"); },
    _loadFinish() { calls.push("finish"); },
    _loadHistory() { calls.push("history"); },
    _history: emptyHistoryFake(),
    _hass: {
      config: { state },
      entities: {},
      callWS: async (msg) => {
        calls.push(msg.type);
        const next = answers.shift();
        if (next instanceof Error || (next && next.code)) throw next;
        return next ?? { people: [] };
      },
      connection: {
        addEventListener: (type, fn) => (listeners[type] = fn),
        removeEventListener: (type) => delete listeners[type],
      },
    },
  });
  fake._onReady = () => fake._onReconnect();
  return { fake, calls, timers, listeners };
}

function fakeTimers() {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const pending = [];
  globalThis.setTimeout = (fn, ms) => (pending.push({ fn, ms }), pending.length);
  globalThis.clearTimeout = () => {};
  return {
    pending,
    restore() {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
    },
  };
}

test("a first call that fails (Home Assistant starting) is 'not known yet', then works", async () => {
  const t = fakeTimers();
  try {
    const { fake, calls } = apiCard({ answers: [{ code: "not_loaded" }, { people: [ALEX] }], state: "STARTING" });
    await proto._detectApi.call(fake);
    assert.equal(fake._api, "unknown");
    assert.equal(t.pending.at(-1).ms, 2000, "asked again soon");
    await t.pending.at(-1).fn();
    assert.equal(fake._api, true);
    assert.ok(calls.includes("unfinished"));
  } finally {
    t.restore();
  }
});

test("unknown command while Home Assistant is starting isn't an old integration", async () => {
  const t = fakeTimers();
  try {
    const { fake } = apiCard({ answers: [{ code: "unknown_command" }], state: "STARTING" });
    await proto._detectApi.call(fake);
    assert.equal(fake._api, "unknown");
  } finally {
    t.restore();
  }
});

test("a truly old integration: unknown command once running; it can still log, and is asked again quietly", async () => {
  const t = fakeTimers();
  try {
    const { fake } = apiCard({ answers: [{ code: "unknown_command" }, { code: "unknown_command" }] });
    await proto._detectApi.call(fake);
    assert.equal(fake._api, false);
    assert.equal(proto.__lookupGetter__("_apiKnown").call(fake), true, "start is allowed");
    await t.pending.at(-1).fn();
    assert.equal(fake._api, false, "stays old, quietly");
    assert.ok(t.pending.at(-1).ms >= 4000, "backing off");
  } finally {
    t.restore();
  }
});

test("while connecting, the start button can't begin a second log", () => {
  const fake = idleCard(null);
  fake._api = "unknown";
  const html = proto._renderIdle.call(fake);
  assert.match(html, /<button class="start" data-action="start" disabled/);
  assert.match(html, /Connecting to Migraine Barometer…/);
  const runs = [];
  Object.assign(fake, { _run: () => runs.push("start"), _message: null, _anchor: null });
  proto._onClick.call(fake, { target: { closest: () => ({ disabled: false, getAttribute: () => null, dataset: { action: "start" }, id: "" }) } });
  assert.deepEqual(runs, []);
});

test("a failed subscribe is tried again later, then works", async () => {
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    let fail = true;
    const fake = Object.create(proto);
    Object.defineProperty(fake, "isConnected", { get: () => true });
    let subscribed = 0;
    Object.assign(fake, {
      _api: true,
      _config: { person: "binary_sensor.alex_attack" },
      _subFor: null,
      _unsub: null,
      _subRetryAt: 0,
      _subTry: 0,
      _hass: {
        connection: {
          subscribeMessage: async () => {
            if (fail) throw new Error("not ready");
            subscribed += 1;
            return () => {};
          },
        },
      },
    });
    await proto._subscribe.call(fake);
    assert.equal(fake._subFor, null, "not stuck after a failure");
    await proto._subscribe.call(fake);
    assert.equal(subscribed, 0, "waits before trying again");
    now += 3000;
    fail = false;
    await proto._subscribe.call(fake);
    assert.equal(subscribed, 1);
    assert.equal(fake._subFor, "binary_sensor.alex_attack");
  } finally {
    Date.now = realNow;
  }
});

test("reconnect refreshes everything; disconnect removes the listener and timers", async () => {
  const { fake, listeners } = apiCard({ answers: [] });
  const done = [];
  Object.assign(fake, {
    _api: true,
    _lastOpenId: "e1",
    _view: "finish",
    _unsubscribe() { done.push("unsub"); },
    _refreshPerson: async () => (done.push("people"), true),
    _loadUnfinished() { done.push("unfinished"); },
    _loadOpenEntry() { done.push("open"); },
    _loadFinish() { done.push("finish"); },
    _loadHistory() { done.push("history"); },
    _history: emptyHistoryFake(),
    _update() { done.push("update"); },
    _checkIn: { pain: "mild", function: "", back: "", note: "" },
    _typing: { "h-notes": "half-typed" },
  });
  proto._onReconnect.call(fake);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(done.sort(), ["finish", "people", "unfinished", "unsub", "update"].sort());
  assert.equal(fake._lastOpenId, undefined, "the update fetches the open entry again");
  assert.equal(fake._history.stale, true, "History reloads when next shown");
  assert.equal(fake._checkIn.pain, "mild", "half-answered check-in kept");
  assert.equal(fake._typing["h-notes"], "half-typed", "typed text kept");
  // connected / disconnected
  const added = [];
  const removed = [];
  Object.assign(fake, {
    shadowRoot: { addEventListener() {}, removeEventListener() {} },
    _hass: { ...fake._hass, connection: { addEventListener: (t) => added.push(t), removeEventListener: (t) => removed.push(t) } },
    _apiTimer: 7,
  });
  proto.connectedCallback.call(fake);
  proto.disconnectedCallback.call(fake);
  assert.deepEqual(added, ["ready"]);
  assert.deepEqual(removed, ["ready"]);
  assert.equal(fake._apiTimer, null);
  assert.equal(fake._tick, null);
  void listeners;
});

test("Finish screen: a deleted log goes back with a message; a lost connection keeps it", async () => {
  const make = (error) => {
    const fake = Object.create(proto);
    const said = [];
    Object.assign(fake, {
      _api: true,
      _entityId_: "x",
      _config: { person: "binary_sensor.alex_attack" },
      _finish: { id: "s1", entry: { entry_id: "s1" }, from: "main" },
      _unfinished: { entry_id: "s1" },
      _view: "finish",
      _hass: { callWS: async () => Promise.reject(error) },
      _closeFinish() { this._view = "main"; this._finish = null; },
      _say: (text) => said.push(text),
      _render() {},
    });
    return { fake, said };
  };
  const gone = make({ code: "not_found" });
  await proto._loadFinish.call(gone.fake);
  assert.equal(gone.fake._view, "main");
  assert.equal(gone.fake._unfinished, null);
  assert.deepEqual(gone.said, ["That attack was deleted in another window."]);
  const lost = make({ code: 3, message: "Connection lost" });
  await proto._loadFinish.call(lost.fake);
  assert.equal(lost.fake._view, "finish");
  assert.equal(lost.fake._finish.entry.entry_id, "s1");
});

test("the warning sign's CSS escape survives the template literal", () => {
  const css = card.MigraineBarometerCard ? SOURCE : "";
  assert.match(css, /content: "⚠\\\\FE0E  "/);
  assert.ok(!/content: "[^"]*[^\\]\\[0-9A-F]{4}/.test(SOURCE.replace(/\\\\[0-9A-F]{4}/g, "")), "every CSS escape is doubled");
});

test("Undo changes appears and goes with Save changes, without a redraw", () => {
  const row = { children: [] };
  let undo = null;
  const save = {
    disabled: true,
    parentElement: { querySelector: () => undo },
    insertAdjacentHTML: (_where, html) => {
      undo = { html, remove: () => (undo = null) };
    },
  };
  let dirty = true;
  const fake = Object.assign(Object.create(proto), {
    _busy: false,
    _isDirty: () => dirty,
    shadowRoot: { querySelector: () => save },
  });
  proto._enableSaveChanges.call(fake);
  assert.equal(save.disabled, false);
  assert.match(undo.html, /data-action="undo-changes"[^>]*>Undo changes</);
  dirty = false;
  proto._enableSaveChanges.call(fake);
  assert.equal(save.disabled, true);
  assert.equal(undo, null);
  void row;
});

test("picking an answer doesn't widen its chip: the tick's space is always kept", () => {
  assert.match(SOURCE, /\.chip input \+ span::before \{ content: "✓ "; white-space: pre; visibility: hidden; \}/);
  assert.match(SOURCE, /\.chip input:checked \+ span::before \{ visibility: visible; \}/);
});

test("US spelling in everything visible", () => {
  assert.ok(!/colour|behaviour|favourite|centre|organis|recognis/i.test(SOURCE));
  assert.match(SOURCE, /Calm colors/);
});

/* --- v0.0.23: the real restart sequence: empty answers while loading -------- */

test("new card element: people [] while the place loads, then the person: known only then, and reloaded", async () => {
  const t = fakeTimers();
  try {
    const { fake, calls } = apiCard({ answers: [{ people: [] }, { people: [ALEX] }], state: "RUNNING" });
    await proto._detectApi.call(fake);
    assert.equal(fake._api, "unknown", "an empty list isn't final");
    assert.equal(fake._person, undefined);
    assert.ok(fake._missingSince > 0);
    await t.pending.at(-1).fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(fake._api, true);
    assert.equal(fake._person.attack_entity, "binary_sensor.alex_attack");
    assert.equal(fake._missingSince, 0);
    assert.ok(calls.includes("unfinished"));
    assert.equal(fake._history.stale, true);
  } finally {
    t.restore();
  }
});

test("kept card element: after a reconnect, people [] puts it back to 'not known' and asks again", async () => {
  const t = fakeTimers();
  try {
    const { fake, calls } = apiCard({ answers: [{ people: [] }, { people: [ALEX] }] });
    Object.assign(fake, { _api: true, _person: { ...ALEX }, _unsubscribe() {} });
    proto._onReconnect.call(fake);
    await new Promise((r) => setImmediate(r));
    assert.equal(fake._api, "unknown");
    assert.equal(fake._person.attack_entity, "binary_sensor.alex_attack", "the old person is kept meanwhile");
    await t.pending.at(-1).fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(fake._api, true);
    assert.ok(calls.includes("unfinished"));
  } finally {
    t.restore();
  }
});

test("an older integration without current_entry_id still uses the newest saved entry", async () => {
  const fake = idleCard(null);
  Object.defineProperty(fake, "isConnected", { get: () => true });
  const asked = [];
  Object.assign(fake, {
    _loadTry: 0,
    _loadTimer: null,
    _unfinishedLoading: false,
    _endKnown: new Map(),
    _render() {},
    _call: async (svc) => (asked.push(svc), { entries: [savedEntry(5)] }),
    _fetchEntry: async (id) => ({ ...savedEntry(5), entry_id: id }),
    _noteEnd() {},
    _has: () => false,
  });
  await proto._loadUnfinished.call(fake);
  assert.deepEqual(asked, ["list_entries"]);
  assert.equal(fake._unfinished.entry_id, "s1");
  assert.equal(proto.__lookupGetter__("_waitingForCurrent").call(fake), false);
});

test("a failed list_entries is asked again too", async () => {
  const t = fakeTimers();
  try {
    const fake = idleCard(null);
    Object.defineProperty(fake, "isConnected", { get: () => true });
    Object.assign(fake, {
      _loadTry: 0,
      _loadTimer: null,
      _unfinishedLoading: false,
      _render() {},
      _call: async () => Promise.reject(new Error("not loaded")),
    });
    await proto._loadUnfinished.call(fake);
    assert.equal(t.pending.length, 1);
  } finally {
    t.restore();
  }
});

test("NOT_RUNNING says Connecting, not 'Can't find'; a person missing a minute while RUNNING says can't find", () => {
  const { fake, root } = renderCard();
  fake._config = { person: "binary_sensor.alex_attack" };
  fake._api = "unknown";
  fake._hass = { states: {}, locale: {}, config: { state: "NOT_RUNNING" } };
  proto._render.call(fake);
  assert.match(root.parts.stack.innerHTML, /Connecting to Migraine Barometer…/);
  assert.ok(!root.parts.stack.innerHTML.includes("Can't find"));
  fake._hass = { states: { "binary_sensor.alex_attack": { state: "off", attributes: {} } }, locale: {}, config: { state: "RUNNING" } };
  fake._entities = { name: "Alex", byKey: {} };
  fake._missingSince = Date.now() - 61_000;
  proto._render.call(fake);
  assert.match(root.parts.stack.innerHTML, /Can't find the Migraine Barometer person/);
  fake._missingSince = Date.now() - 5_000;
  proto._render.call(fake);
  assert.match(root.parts.stack.innerHTML, /Connecting to Migraine Barometer…/);
});

test("with conclude, the main screen says the log isn't concluded yet", () => {
  const fake = Object.assign(idleCard(savedEntry(5)), { _has: (svc) => svc === "conclude" });
  assert.match(proto._renderIdle.call(fake), /saved, but the log isn't concluded yet/);
  const old = Object.assign(idleCard(savedEntry(5)), { _has: () => false });
  assert.match(proto._renderIdle.call(old), /saved, but not closed out yet: it has no end time/);
});

test("a picked chip keeps its font weight, so its width doesn't change", () => {
  const checked = SOURCE.match(/\.chip input:checked \+ span \{([^}]*)\}/)[1];
  assert.ok(!/font-weight/.test(checked));
});

test("Finish screen: an entry that couldn't be loaded is asked for again", async () => {
  const t = fakeTimers();
  try {
    let answer = Promise.reject({ code: 3 });
    const fake = Object.create(proto);
    Object.defineProperty(fake, "isConnected", { get: () => true });
    Object.assign(fake, {
      _api: true,
      _config: { person: "binary_sensor.alex_attack" },
      _finish: { id: "s1", entry: null, from: "main" },
      _view: "finish",
      _loadTry: 0,
      _loadTimer: null,
      _hass: { callWS: () => answer },
      _refreshPerson: async () => true,
      _loadUnfinished() {},
      _noteEnd() {},
      _render() {},
    });
    Object.defineProperty(fake, "_isOpen", { get: () => false });
    answer.catch(() => {});
    await proto._loadFinish.call(fake);
    assert.equal(fake._finish.retrying, true);
    assert.equal(t.pending.length, 1);
    answer = Promise.resolve({ entry_id: "s1", onset: new Date().toISOString() });
    await t.pending.at(-1).fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(fake._finish.entry.entry_id, "s1");
  } finally {
    t.restore();
  }
});

/* --- v0.0.24: the current log needn't be the newest saved one --------------- */

/** A card whose person names current log A; /entry answers from `entries` (or an error). */
function currentCard({ current = "A", entries = {}, people = null, error = null } = {}) {
  const fake = idleCard(null);
  Object.defineProperty(fake, "isConnected", { get: () => true });
  const asked = [];
  Object.assign(fake, {
    _entityId_: null,
    _person: { ...fake._person, current_entry_id: current },
    _loadTry: 0,
    _loadTimer: null,
    _loadFailSince: 0,
    _unfinishedLoading: false,
    _endKnown: new Map(),
    _history: emptyHistoryFake(),
    _render() {},
    _has: (svc) => svc === "conclude",
    _call: async (svc) => {
      asked.push(svc);
      return { entries: [{ ...savedEntry(1), entry_id: "B", concluded_at: "2026-12-13T10:00:00Z" }] };
    },
  });
  fake._hass = {
    ...fake._hass,
    callWS: async (msg) => {
      asked.push(msg.type + (msg.entry_id ? `:${msg.entry_id}` : ""));
      if (msg.type.endsWith("/people")) {
        return { people: [{ ...(people ? people() : fake._person), attack_entity: "binary_sensor.alex_attack" }] };
      }
      if (error) throw error();
      const entry = entries[msg.entry_id];
      if (!entry) throw { code: "not_found" };
      return entry;
    },
  };
  return { fake, asked };
}

const LOG_A = { ...savedEntry(30), entry_id: "A", concluded_at: null };

test("A still open behind a concluded B: on load, A is the log in progress and start isn't held", async () => {
  const t = fakeTimers();
  try {
    const { fake, asked } = currentCard({ entries: { A: LOG_A } });
    await proto._loadUnfinished.call(fake);
    assert.ok(asked.includes("migraine_barometer/entry:A"));
    assert.ok(!asked.includes("list_entries"), "no newest-saved lookup");
    assert.equal(fake._unfinished.entry_id, "A");
    assert.equal(proto.__lookupGetter__("_waitingForCurrent").call(fake), false);
    assert.match(proto._renderIdle.call(fake), /Migraine in progress/);
    assert.equal(t.pending.length, 0, "nothing to retry");
  } finally {
    t.restore();
  }
});

test("A behind B on a live update: the event's current log is loaded, not the old one", async () => {
  const t = fakeTimers();
  try {
    const { fake, asked } = currentCard({ current: null, entries: { A: LOG_A } });
    fake._lastOpenId = null;
    fake._finish = null;
    fake._view = "main";
    proto._onLogChanged.call(fake, { changed: ["B"], check_in_due: false, next_check_in: null, current_entry_id: "A" });
    await new Promise((r) => setImmediate(r));
    assert.ok(asked.includes("migraine_barometer/entry:A"));
    assert.equal(fake._unfinished.entry_id, "A");
  } finally {
    t.restore();
  }
});

test("A behind B after a reconnect: reloaded through the current log", async () => {
  const t = fakeTimers();
  try {
    const { fake, asked } = currentCard({ entries: { A: LOG_A } });
    Object.assign(fake, { _api: true, _view: "main", _unsubscribe() {}, _update() {}, _loadFinish() {}, _loadHistory() {} });
    proto._onReconnect.call(fake);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.ok(asked.includes("migraine_barometer/people"), asked.join());
    assert.ok(asked.includes("migraine_barometer/entry:A"), asked.join());
    assert.equal(fake._unfinished.entry_id, "A");
  } finally {
    t.restore();
  }
});

test("current log deleted: ask for the person again and go by the new answer", async () => {
  const t = fakeTimers();
  try {
    const { fake } = currentCard({ entries: {}, people: () => ({ ...ALEX, fields: FIELDS_END, current_entry_id: null }) });
    fake._unfinished = { ...LOG_A };
    await proto._loadUnfinished.call(fake);
    assert.equal(fake._person.current_entry_id, null);
    assert.equal(fake._unfinished, null);
    assert.equal(proto.__lookupGetter__("_waitingForCurrent").call(fake), false);
    assert.match(proto._renderIdle.call(fake), /data-action="start" (?!disabled)/);
  } finally {
    t.restore();
  }
});

test("loads failing for over a minute: the person can start anyway", async () => {
  const t = fakeTimers();
  const realNow = Date.now;
  let now = 5_000_000;
  Date.now = () => now;
  try {
    const { fake } = currentCard({ error: () => ({ code: 3, message: "Connection lost" }) });
    await proto._loadUnfinished.call(fake);
    assert.equal(proto.__lookupGetter__("_waitingForCurrent").call(fake), true, "held while it's failing");
    assert.match(proto._renderIdle.call(fake), /data-action="start" disabled/);
    assert.ok(t.pending.length >= 1, "asked again");
    now += 61_000;
    assert.equal(proto.__lookupGetter__("_waitingForCurrent").call(fake), false);
    assert.ok(!/data-action="start" disabled/.test(proto._renderIdle.call(fake)));
  } finally {
    Date.now = realNow;
    t.restore();
  }
});

test("a current log that's concluded or over 72 hours old never holds the start button", async () => {
  const t = fakeTimers();
  try {
    const old = { ...savedEntry(100), entry_id: "A", concluded_at: null };
    const { fake } = currentCard({ entries: { A: old } });
    await proto._loadUnfinished.call(fake);
    assert.equal(proto.__lookupGetter__("_waitingForCurrent").call(fake), false);
    assert.equal(t.pending.length, 0);
  } finally {
    t.restore();
  }
});

test("a missing entity just after a reconnect says Connecting, then Can't find after the grace", () => {
  const { fake, root } = renderCard();
  fake._config = { person: "binary_sensor.alex_attack" };
  fake._api = true;
  fake._hass = { states: {}, locale: {}, config: { state: "RUNNING" } };
  proto._render.call(fake);
  assert.match(root.parts.stack.innerHTML, /Connecting to Migraine Barometer…/);
  fake._entityMissingSince = Date.now() - 21_000;
  proto._render.call(fake);
  assert.match(root.parts.stack.innerHTML, /Can't find the Migraine Barometer person/);
});

/* --- v0.0.25: redraw when the integration's actions arrive ------------------ */

test("the card redraws when the integration's actions arrive after a restart", () => {
  let renders = 0;
  const fake = Object.create(proto);
  Object.assign(fake, {
    _config: { person: "binary_sensor.alex_attack" },
    _api: true,
    _view: "main",
    _history: { stale: false, loaded: true },
    _signature: "",
    _subscribe() {},
    _loadOpenEntry() {},
    _loadUnfinished() {},
    _render() { renders += 1; },
    _hass: { states: {}, entities: {}, services: {}, locale: {} },
  });
  proto._update.call(fake);
  assert.equal(renders, 1);
  proto._update.call(fake);
  assert.equal(renders, 1, "nothing changed");
  fake._hass = { ...fake._hass, services: { migraine_barometer: { conclude: {}, check_in: {} } } };
  proto._update.call(fake);
  assert.equal(renders, 2, "the actions arrived");
});
