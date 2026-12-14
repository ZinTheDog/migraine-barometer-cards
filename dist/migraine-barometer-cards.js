/*
 * Migraine Barometer Log card for Home Assistant (migraine-barometer-cards).
 *
 * One card shows one person's whole flow: the big Start button, the
 * follow-ups while an attack is open, and History (edit, add, delete,
 * recent attacks, CSV export).
 *
 * Plain JavaScript, no build step, no third-party code. It talks only to
 * the Home Assistant it runs in: the integration's actions (with
 * return_response where needed) and its websocket commands
 * (migraine_barometer/people, /entry, /subscribe; integration 0.1.0+).
 * It stores nothing in the browser and never shows coordinates.
 */

const CARD_VERSION = "0.1.0";
const DOMAIN = "migraine_barometer";
const TAG = "migraine-barometer-log-card";
const EDITOR_TAG = "migraine-barometer-log-card-editor";

const OTHER = "__other__";
const FOLLOW_HINT = "Now (follows the clock until you change it)";
const RECENT_COUNT = 10;
// A saved attack with no end time counts as "not closed out" for this
// long after its onset: 72 hours, the longest a migraine attack lasts
// (ICHD-3). After that the main screen goes back to normal.
const UNFINISHED_HOURS = 72;
const STEP_ACTIONS = new Set(["aura-ended", "eased-now", "eased-slept", "no-aura", "no-aura-undo", "conclude"]);

/*
 * Integration 0.0.30's check-ins, Conclude and add_dose. The card looks
 * for each action in hass.services and hides what isn't there yet. The
 * names below are the agreed contract, kept in one place.
 */
const AURA_HELP =
  "All visual aura is gone (no zigzags, shimmering, flashing, blind spots or blurry patches) and your vision is back to normal.";
const EASED_HELP = "The headache is no worse than mild and isn't coming back.";
const CHECK_IN_TITLES = {
  two_hour: "2-hour check-in",
  after_dose: "Check-in after your last dose",
  next_day: "Next-day check-in",
  manual: "Check-in",
};
const PAIN_CHOICES = [["none", "None"], ["mild", "Mild"], ["moderate", "Moderate"], ["severe", "Severe"]];
const FUNCTION_CHOICES = [["normal", "Normal"], ["slowed", "Slowed down"], ["lie_down", "Need to lie down"]];
const BACK_CHOICES = [["yes", "Yes"], ["mostly", "Mostly"], ["not_yet", "Not yet"]];
// end_time_source: "user" (Now or Earlier…), "slept_it_off", or "checkin"
// (set by the integration from a check-in with no more than mild pain).
const EASED_SOURCES = { slept_it_off: "Slept it off", checkin: "From your check-in" };
const ENTITY_GRACE_MS = 20 * 1000; // a missing entity just after a reconnect says "Connecting…" this long
const HOLD_START_MS = 60 * 1000; // never keep the start button off longer than this while loads fail
const MISSING_AFTER_MS = 60 * 1000; // a person still not listed after this, with Home Assistant running, is "can't find"
const MESSAGE_SECONDS = 10; // how long a success shows on a long screen
const CLOSE_MS = 300; // how long a message takes to close its space
const TOUCH_WAIT_MS = 1500; // a message waits this long after a touch to close
const PICKER_COUNT = 100;

// The open-attack screen shows these at the top; the rest go under
// "More details".
const QUICK_FIELDS = new Set(["headache_severity", "notes", "end_time"]);

/* ------------------------------------------------------------------ */
/* Labels (English, matching the integration's strings.json)           */
/* ------------------------------------------------------------------ */

const GROUP_LABELS = {
  core: "Times",
  basics: "Basics",
  common_triggers: "Common triggers",
  symptom_detail: "Symptom detail",
  track_menstrual_cycle: "Menstrual cycle",
};

const FIELD_LABELS = {
  aura_side: ["Side of vision affected (aura)", ""],
  headache_severity: ["Severity (0–10)", "0 is none, 10 is the worst."],
  nausea: ["Nausea", ""],
  sleep_hours: ["Sleep the night before", ""],
  last_meal: ["Last meal", "When you last ate before the attack."],
  stress: ["Stress (0–10)", "0 is none, 10 is the worst."],
  notes: ["Notes", "Anything else worth remembering."],
  alcohol: ["Alcohol", "In the day before."],
  bright_light: ["Bright light", "Bright or flickering light."],
  strong_smells: ["Strong smells", ""],
  skipped_caffeine: ["Skipped caffeine", "Less caffeine than usual."],
  screen_time: ["Screen time", "A lot of screen time."],
  dehydration: ["Dehydration", "Not enough to drink."],
  light_sensitivity: ["Light sensitivity", "Light bothered you during the attack."],
  sound_sensitivity: ["Sound sensitivity", "Sound bothered you during the attack."],
  aura_type: ["Aura type", "Pick one or more."],
  headache_location: ["Headache location", "Pick one or more."],
  end_time: ["Headache eased", "Can't be before the onset."],
  cycle_day: ["Cycle day", "Day 1 is the first day of your period."],
  cycle_phase: ["Cycle phase", ""],
};

const OPTION_LABELS = {
  aura_side: { left: "Left", right: "Right", both: "Both sides", none: "No aura" },
  aura_type: {
    visual: "Visual (zigzags, flashes, blind spots)",
    sensory: "Sensory (tingling or numbness)",
    speech: "Speech (trouble finding or saying words)",
  },
  headache_location: {
    left: "Left side",
    right: "Right side",
    forehead: "Forehead",
    temples: "Temples",
    behind_eyes: "Behind the eyes",
    top: "Top of the head",
    back: "Back of the head",
    neck: "Neck",
  },
  cycle_phase: {
    menstrual: "During my period",
    follicular: "After my period (follicular)",
    ovulation: "Around ovulation",
    luteal: "Before my next period (luteal)",
  },
};

const fieldLabel = (key) => FIELD_LABELS[key]?.[0] || key.replace(/_/g, " ");
const fieldHint = (key) => FIELD_LABELS[key]?.[1] || "";
const optionLabel = (key, option) => OPTION_LABELS[key]?.[option] || option.replace(/_/g, " ");

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

const pad = (n) => String(n).padStart(2, "0");

/** The time zone the user sees times in (their profile setting). */
function timeZoneOf(hass) {
  const zone = hass?.locale?.time_zone;
  if (zone === "server" && hass?.config?.time_zone) return hass.config.time_zone;
  return undefined; // the browser's own zone
}

function partsIn(date, tz) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const out = {};
  for (const part of fmt.formatToParts(date)) out[part.type] = part.value;
  return {
    y: Number(out.year),
    m: Number(out.month),
    d: Number(out.day),
    h: Number(out.hour) % 24,
    mi: Number(out.minute),
  };
}

/** A Date as the value of an <input type="datetime-local"> in a zone. */
function toInput(date, tz) {
  if (!date) return "";
  const p = partsIn(date, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** An <input type="datetime-local"> value, read as wall time in a zone. */
function fromInput(value, tz) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || "");
  if (!match) return null;
  const [y, m, d, h, mi] = match.slice(1).map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi);
  let guess = wall;
  for (let i = 0; i < 2; i += 1) {
    const p = partsIn(new Date(guess), tz);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
    guess += wall - shown;
  }
  return new Date(guess);
}

function parseTime(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * 12- or 24-hour clock, from the user's profile (hass.locale.time_format):
 * "12", "24", "system" (the browser's own choice) or "language" (the
 * language's usual clock: undefined lets Intl pick it).
 */
function hour12(hass) {
  const format = hass?.locale?.time_format;
  if (format === "12") return true;
  if (format === "24") return false;
  if (format === "system") {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12;
  }
  return undefined;
}

function fmtTime(hass, date) {
  if (!date) return "";
  return new Intl.DateTimeFormat(hass?.locale?.language || undefined, {
    timeZone: timeZoneOf(hass),
    hour: "numeric",
    minute: "2-digit",
    hour12: hour12(hass),
  }).format(date);
}

function fmtDay(hass, date) {
  if (!date) return "";
  const tz = timeZoneOf(hass);
  return new Intl.DateTimeFormat(hass?.locale?.language || undefined, {
    timeZone: tz,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: partsIn(date, tz).y === partsIn(new Date(), tz).y ? undefined : "numeric",
  }).format(date);
}

const fmtDayTime = (hass, date) => (date ? `${fmtDay(hass, date)}, ${fmtTime(hass, date)}` : "");

/**
 * An entry's summary with times in the user's own format, built from the
 * full entry (the integration's summary text always uses 24-hour times).
 * Same parts as the integration's: severity, medications, aura end.
 */
function entrySummary(hass, entry) {
  const parts = [];
  const severity = entry?.fields?.headache_severity;
  if (severity !== undefined && severity !== null) parts.push(`Severity ${severity}/10`);
  const meds = entry?.medications || [];
  if (meds.length) {
    parts.push(`Medication: ${meds.map((m) => `${m.name} ${fmtTime(hass, parseTime(m.time))}`).join(", ")}`);
  }
  const aura = parseTime(entry?.aura_end);
  if (aura) parts.push(`Aura ended ${fmtTime(hass, aura)}`);
  if (!parts.length) parts.push("No severity or medication recorded");
  return parts.join("; ");
}

/**
 * The integration's summary text (list_entries has no times of its own)
 * with each 24-hour "HH:MM" shown in the user's format. Those times are
 * in Home Assistant's time zone, on or just before the onset's day.
 */
function localizeSummary(hass, text, onsetIso) {
  const clean = cleanSummary(text);
  const onset = parseTime(onsetIso);
  if (!onset) return clean;
  const haZone = hass?.config?.time_zone || undefined;
  const day = toInput(onset, haZone).slice(0, 10);
  return clean.replace(/\b([01]\d|2[0-3]):([0-5]\d)\b/g, (all, h, m) => {
    const when = fromInput(`${day}T${h}:${m}`, haZone);
    return when ? fmtTime(hass, when) : all;
  });
}

function errorText(err) {
  if (!err) return "Something went wrong.";
  if (typeof err === "string") return err;
  return err.message || err.error?.message || "Something went wrong.";
}

/** A check-in's kind, from the contract's name or a near spelling of it. */
function checkInKind(kind) {
  const k = String(kind || "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
  if (k === "2h" || k === "2_hour" || k === "two_hours") return "two_hour";
  if (k === "last_dose" || k === "after_last_dose" || k === "dose") return "after_dose";
  return CHECK_IN_TITLES[k] ? k : "manual";
}

const choiceLabel = (choices, value) => choices.find(([v]) => v === value)?.[1] || "";

/** "45 min" or "2 h 30 min" after the onset, for a check-in's timeline row. */
function sinceOnset(onset, time) {
  if (!onset || !time) return "";
  const minutes = Math.max(0, Math.round((time - onset) / 60000));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** One past check-in, as a short line: "2 h · Mild · Slowed down". */
function checkInLine(checkIn, onset) {
  const kind = checkInKind(checkIn.kind);
  const time = parseTime(checkIn.time ?? checkIn.at ?? checkIn.answered_at);
  const when = kind === "next_day" ? "Next day" : sinceOnset(onset, time) || "Check-in";
  const parts = [when, choiceLabel(PAIN_CHOICES, checkIn.pain), choiceLabel(FUNCTION_CHOICES, checkIn.function)];
  const back = choiceLabel(BACK_CHOICES, checkIn.back_to_normal);
  if (back) parts.push(`Back to normal: ${back}`);
  return parts.filter(Boolean).join(" · ");
}

/** How the headache-eased time was set (now, earlier, slept_off, check_in). */
function easedSource(entry) {
  const source = String(entry?.end_time_source ?? entry?.fields?.end_time_source ?? "");
  return source.startsWith("check") ? "checkin" : source;
}

const CONTINUE_LATER = "Everything's kept. It's still in progress: tap Migraine in progress to add more.";

/** "just now", "25 min ago", "2 h 5 min ago": how long since a dose. */
function agoText(time, now) {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min ago` : `${hours} h ago`;
}

/** Whether an onset is recent enough for its attack to count as not closed out. */
function unfinishedOnset(onsetIso, now) {
  const onset = parseTime(onsetIso);
  if (!onset) return false;
  const age = now - onset;
  return age >= 0 && age < UNFINISHED_HOURS * 3600 * 1000;
}

/** The summary without the trailing "In progress" the integration adds. */
const cleanSummary = (text) =>
  String(text || "")
    .replace(/;?\s*In progress$/, "")
    .trim();

const isEmpty = (value) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A selector that finds the same control again after a re-render. */
function focusSelector(el) {
  if (!el || el.tagName === "DIALOG") return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  const d = el.dataset || {};
  if (!d.action) return null;
  return ["action", "step", "index", "scope", "key"]
    .filter((name) => d[name] !== undefined)
    .map((name) => `[data-${name}="${CSS.escape(d[name])}"]`)
    .join("");
}

/**
 * The edit_entry data for History's draft: changed values are sent, and
 * emptied ones go in "clear". Returns {data} or {error} (a message).
 */
function buildEditRequest(entryId, draft) {
  const data = { entry_id: entryId };
  const clear = [];
  if (draft.onset) data.onset = draft.onset;
  if (draft.aura_end === null) clear.push("aura_end");
  else if (draft.aura_end) data.aura_end = draft.aura_end;
  if (draft.medications !== undefined) {
    const nameless = draft.medications.findIndex((m) => !String(m.name || "").trim());
    if (nameless >= 0) {
      return { error: "Give each medication a name, or remove it.", field: `hm-name-${nameless}` };
    }
    if (draft.medications.length === 0) clear.push("medications");
    else {
      data.medications = draft.medications.map((m) => {
        const item = { name: m.name.trim() };
        if (m.time) item.time = m.time;
        return item;
      });
    }
  }
  for (const [key, value] of Object.entries(draft.fields || {})) {
    if (value === null) clear.push(key);
    else data[key] = value;
  }
  if (clear.length) data.clear = clear;
  return { data };
}

/* ------------------------------------------------------------------ */
/* Finding the person                                                  */
/* ------------------------------------------------------------------ */

/** People of this integration, from the registries every user's browser has. */
function listPeople(hass) {
  const people = [];
  for (const entry of Object.values(hass?.entities || {})) {
    if (entry.platform !== DOMAIN || entry.translation_key !== "attack_in_progress") continue;
    const device = hass.devices?.[entry.device_id];
    people.push({
      entity_id: entry.entity_id,
      device_id: entry.device_id,
      name: device?.name_by_user || device?.name || entry.entity_id,
    });
  }
  return people.sort((a, b) => a.name.localeCompare(b.name));
}

/** The person's own entities by translation key, from their device. */
function personEntities(hass, attackEntity) {
  const start = hass?.entities?.[attackEntity];
  if (!start || start.platform !== DOMAIN || !start.device_id) return null;
  const byKey = {};
  for (const entry of Object.values(hass.entities)) {
    if (entry.device_id === start.device_id && entry.platform === DOMAIN && entry.translation_key) {
      byKey[entry.translation_key] = entry.entity_id;
    }
  }
  const device = hass.devices?.[start.device_id];
  return {
    deviceId: start.device_id,
    name: device?.name_by_user || device?.name || "",
    byKey,
  };
}

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const STYLES = `
:host {
  --mb-text: var(--primary-text-color);
  --mb-muted: var(--secondary-text-color);
  --mb-accent: var(--primary-color);
  --mb-on-accent: var(--text-primary-color, #fff);
  --mb-start: var(--primary-color);
  --mb-on-start: var(--text-primary-color, #fff);
  --mb-surface: var(--secondary-background-color, rgba(127,127,127,0.12));
  --mb-field: var(--card-background-color, transparent);
  --mb-line: var(--divider-color, rgba(127,127,127,0.3));
  --mb-error: var(--error-color, #db4437);
  --mb-ready: var(--warning-color, #F2A93B);
  --mb-on-ready: #1b1b1b;
  --mb-progress: #F2A93B;
  --mb-on-progress: #1A1300;
  --mb-radius: var(--ha-card-border-radius, 12px);
  /* Done for now's outline: one green with at least 3:1 against the card
     in light (#fff, 3.41:1), dark (#1c1c1c, 5.0:1) and Calm (#1F3A5F,
     3.37:1). */
  --mb-later: #3A9D5D;
  display: block;
}
:host([calm]) {
  --mb-text: #E6EEF7;
  --mb-muted: #B4C6DB;
  --mb-accent: #8FB6E0;
  --mb-on-accent: #10233B;
  --mb-start: #F2A93B;
  --mb-on-start: #1A1300;
  --mb-surface: #2A4A73;
  --mb-field: #183150;
  --mb-line: #6B8DBA;
  --mb-error: #F4A6A0;
  --mb-ready: #F2A93B;
  --mb-on-ready: #1A1300;
}
ha-card {
  padding: 16px;
  color: var(--mb-text);
  font-size: 16px;
  line-height: 1.45;
}
:host([calm]) ha-card { background: #1F3A5F; color-scheme: dark; }
* { box-sizing: border-box; }
h2:focus { outline: none; }
h2:focus-visible { outline: 3px solid var(--mb-accent); outline-offset: 2px; }
h2, h3 { margin: 0 0 8px; line-height: 1.25; font-weight: 600; }
h2 { font-size: 24px; }
h3 { font-size: 18px; margin-top: 4px; }
p { margin: 0 0 8px; }
code { font-size: 15px; }
.muted { color: var(--mb-muted); }
.stack { display: flex; flex-direction: column; gap: 12px; }
.row { display: flex; gap: 12px; flex-wrap: wrap; }
.row > * { flex: 1 1 140px; }
section { display: flex; flex-direction: column; gap: 14px; padding: 14px 0; border-top: 1px solid var(--mb-line); }
section:first-of-type { border-top: 0; padding-top: 0; }

button, .button {
  font: inherit;
  font-size: 16px;
  font-weight: 600;
  min-height: 48px;
  padding: 10px 16px;
  border-radius: var(--mb-radius);
  border: 1px solid var(--mb-line);
  background: var(--mb-surface);
  color: var(--mb-text);
  cursor: pointer;
  text-align: center;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
button.primary, .button.primary { background: var(--mb-accent); color: var(--mb-on-accent); border-color: transparent; }
button.danger { color: var(--mb-error); border-color: var(--mb-error); background: transparent; }
button.quiet { background: transparent; }
button.block { width: 100%; }
.conclude-offer { display: flex; flex-direction: column; gap: 8px; padding-top: 4px; }
.conclude-offer p { margin: 0; }
/* Done for now: a green outline, not filled. The inner shadow thickens the
   line to 2px without changing the button's size; the focus ring (accent,
   outside, 2px gap) stays separate from it. */
button.later { background: transparent; border-color: var(--mb-later); box-shadow: inset 0 0 0 1px var(--mb-later); }
button.small { min-height: 44px; padding: 6px 12px; font-weight: 500; flex: 0 0 auto; }
button:disabled, [aria-disabled="true"] { opacity: 0.5; cursor: default; }
:focus-visible { outline: 3px solid var(--mb-accent); outline-offset: 2px; }
.start {
  width: 100%;
  min-height: 220px;
  flex-direction: column;
  font-size: 26px;
  background: var(--mb-start);
  color: var(--mb-on-start);
  border: 0;
  border-radius: calc(var(--mb-radius) * 1.5);
}
.start svg { width: 88px; height: 88px; }
.start.progress { background: var(--mb-progress); color: var(--mb-on-progress); min-height: 180px; gap: 4px; }
.start .sub { font-size: 17px; font-weight: 500; }
.checkin { border: 2px solid var(--mb-ready); border-radius: var(--mb-radius); padding: 14px; }
section.checkin:first-of-type { padding-top: 14px; border-top: 2px solid var(--mb-ready); }
.checkin .chip span { min-height: 52px; font-size: 17px; padding: 10px 18px; }
.badge {
  display: inline-block; padding: 2px 10px; border-radius: 999px;
  background: var(--mb-progress); color: var(--mb-on-progress); font-weight: 600;
}
.ready { background: var(--mb-ready); color: var(--mb-on-ready); border-color: transparent; }

label, fieldset > legend { font-weight: 600; }
label { display: flex; flex-direction: column; gap: 6px; }
.hint { font-weight: 400; font-size: 15px; color: var(--mb-muted); }
input, select, textarea {
  font: inherit;
  font-size: 16px;
  min-height: 48px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--mb-line);
  background: var(--mb-field);
  color: var(--mb-text);
  width: 100%;
}
input[type="range"] { padding: 0; border: 0; background: transparent; accent-color: var(--mb-accent); }
textarea { min-height: 96px; resize: vertical; }
.with-clear { display: flex; gap: 8px; align-items: center; }
.with-clear > input { flex: 1 1 auto; min-width: 0; }
.unit { display: flex; gap: 8px; align-items: center; }
.unit > input { flex: 1 1 auto; }
.severity { display: flex; align-items: center; gap: 12px; }
.severity output { min-width: 4.2em; font-size: 20px; font-weight: 700; text-align: right; }

fieldset { border: 0; margin: 0; padding: 0; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip { position: relative; display: inline-flex; flex-direction: row; font-weight: 500; }
.chip input { position: absolute; opacity: 0; width: 100%; height: 100%; margin: 0; min-height: 0; cursor: pointer; }
.chip span {
  display: inline-flex; align-items: center; min-height: 44px; padding: 8px 14px;
  border-radius: 999px; border: 1px solid var(--mb-line); background: var(--mb-surface);
}
/* Same weight checked or not, so picking an answer doesn't change its width. */
.chip input:checked + span { background: var(--mb-accent); color: var(--mb-on-accent); border-color: transparent; }
/* The tick's space is kept on every chip, so picking one moves nothing. */
.chip input + span::before { content: "✓ "; white-space: pre; visibility: hidden; }
.chip input:checked + span::before { visibility: visible; }
.chip input:focus-visible + span { outline: 3px solid var(--mb-accent); outline-offset: 2px; }

details { border: 1px solid var(--mb-line); border-radius: var(--mb-radius); padding: 0 12px; }
details[open] { padding-bottom: 12px; }
summary { min-height: 48px; display: flex; align-items: center; cursor: pointer; font-weight: 600; font-size: 17px; }
details > .stack { margin-top: 4px; }

.steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.step { border: 1px solid var(--mb-line); border-radius: var(--mb-radius); padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.step.current { border: 2px solid var(--mb-ready); background: var(--mb-surface); }
.step.done .hint { color: var(--mb-text); }
.step-head { display: flex; gap: 12px; align-items: center; font-size: 17px; }
.mark {
  flex: 0 0 auto; width: 34px; height: 34px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  border: 2px solid currentColor; font-weight: 700;
}
.step.current .mark { border-color: var(--mb-ready); }
.step.done .mark { background: var(--mb-accent); color: var(--mb-on-accent); border-color: transparent; }
label.inline { flex-direction: row; align-items: center; gap: 12px; font-weight: 500; min-height: 44px; }
label.inline input[type="checkbox"] { width: 26px; height: 26px; min-height: 0; flex: 0 0 auto; accent-color: var(--mb-accent); }
.status { padding: 12px; border-radius: var(--mb-radius); background: var(--mb-surface); }
/* In the flow next to the control that caused it: it never covers one. */
/* A success has the same amber outline as the current Next steps window
   (Aura ended), on every screen. */
.message {
  padding: 12px; border-radius: var(--mb-radius); border: 2px solid var(--mb-ready);
  background: var(--mb-field);
}
:host(:not([calm])) .message { background: var(--card-background-color, #fff); }
/* An error differs by more than color: a thick left edge, a warning
   sign and bold text. The sign is decoration (the live region says it). */
.message.error { border-color: var(--mb-error); border-left-width: 8px; color: var(--mb-error); font-weight: 600; }
.message.error::before { content: "⚠\\FE0E  "; content: "⚠\\FE0E  " / ""; }
.big { font-size: 22px; font-weight: 700; }
ul.recent { list-style: none; margin: 0; padding: 0; }
ul.recent li { padding: 8px 0; border-top: 1px solid var(--mb-line); }
ul.recent li:first-child { border-top: 0; }
.med-row { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--mb-line); border-radius: 8px; }
.nav { display: flex; align-items: center; gap: 8px; }
.nav h2 { margin: 0; }

dialog {
  border: 1px solid var(--mb-line);
  border-radius: var(--mb-radius);
  background: var(--card-background-color, #fff);
  color: var(--primary-text-color);
  max-width: min(92vw, 420px);
  padding: 20px;
  font-size: 16px;
}
:host([calm]) dialog { background: #1F3A5F; color: var(--mb-text); }
dialog::backdrop { background: rgba(0, 0, 0, 0.5); }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
`;

// A simple head-and-spark mark, drawn for this card (no icon font needed).
const HEAD_ICON = `<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
<path d="M34 8c-12 0-21 9-21 20 0 6 2 10 5 13v15h18v-7h6c3 0 5-2 5-5v-6l5-2-5-9c0-11-6-19-13-19z" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/>
<path d="M33 18l-6 12h7l-4 11 10-15h-7l4-8z" fill="currentColor"/>
</svg>`;

const emptyCheckIn = () => ({ pain: "", function: "", back: "", note: "" });

const emptyHistory = () => ({
  loaded: false,
  loading: null,
  again: false,
  entries: [],
  picked: null,
  userPicked: false,
  full: null,
  draft: { fields: {} },
  pastOnset: "",
  export: null,
});

/* ------------------------------------------------------------------ */
/* The card                                                            */
/* ------------------------------------------------------------------ */

class MigraineBarometerCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = null;
    this._hass = null;
    this._view = "main"; // "main" or "history"
    this._busy = false;
    this._message = null; // {text, error, anchor, focus, reveal, announce, main}
    this._touch = { down: false, at: 0 }; // a finger or button on the card, and when
    this._anchor = null; // a selector for the control the user last used
    this._signature = "";
    // null: not asked yet; "checking"; "unknown" (asked, no answer yet:
    // Home Assistant may be starting); true; false (an older integration,
    // still asked again now and then).
    this._api = null;
    this._apiTry = 0; // failed attempts in a row, for the back-off
    this._apiTimer = null;
    this._subRetryAt = 0; // no new subscribe attempt before this (ms)
    this._subTry = 0;
    this._onReady = () => this._onReconnect();
    this._missingSince = 0; // when Home Assistant was running but the person wasn't listed (ms)
    this._loadTry = 0; // failed or doubtful loads of the log in progress, for the back-off
    this._loadTimer = null;
    this._person = null; // this person, from migraine_barometer/people
    this._openEntry = null; // the open entry in full
    this._med = { choice: "", other: "", time: null, follow: true, remember: true };
    this._stepEdit = null; // "aura" or "end" while its time is being set
    this._stepValue = "";
    this._typing = {}; // what's being typed in a text or number box, by element id
    this._openSections = new Set(); // which <details> are open
    this._history = emptyHistory();
    this._unfinished = null; // the newest saved attack, in full, if it has no end time
    this._unfinishedLoading = false;
    this._unfinishedAgain = false;
    this._finish = null; // {id, entry, from}: the saved attack on the Finish screen
    this._endKnown = new Map(); // entry ID -> whether its log is concluded
    this._checkIn = emptyCheckIn(); // the check-in being answered (memory only)
    this._checkInManual = false; // "Check in now" was tapped
    this._dialog = null;
    this._unsub = null;
    this._subFor = null;
    this._tick = null;
    this._onClick = this._onClick.bind(this);
    this._onPointer = this._onPointer.bind(this);
    this._onChange = this._onChange.bind(this);
    this._onInput = this._onInput.bind(this);
    this._onToggle = this._onToggle.bind(this);
  }

  /* --- Home Assistant hooks ------------------------------------------ */

  setConfig(config) {
    if (!config || typeof config !== "object") throw new Error("Invalid configuration");
    if (config.person != null && typeof config.person !== "string") {
      throw new Error("person must be the person's Attack in progress entity");
    }
    const changed = this._config?.person !== config.person;
    this._config = { ...config };
    if (this._config.calm) this.setAttribute("calm", "");
    else this.removeAttribute("calm");
    if (changed) {
      this._person = null;
      this._openEntry = null;
      this._lastOpenId = undefined;
      this._typing = {};
      this._history = emptyHistory();
      this._unfinished = null;
      this._finish = null;
      this._endKnown = new Map();
      if (this._view === "finish") this._view = "main";
      this._unsubscribe();
      if (this._api === true) this._refreshPerson().then(() => this._render());
    }
    this._signature = "";
    this._update();
  }

  set hass(hass) {
    const oldConnection = this._hass?.connection;
    this._hass = hass;
    if (oldConnection !== hass?.connection) {
      oldConnection?.removeEventListener?.("ready", this._onReady);
      if (this.isConnected) hass?.connection?.addEventListener?.("ready", this._onReady);
    }
    if (this._api === null) this._detectApi();
    this._update();
  }

  get hass() {
    return this._hass;
  }

  getCardSize() {
    return 8;
  }

  getGridOptions() {
    return { columns: 12, rows: "auto", min_columns: 6 };
  }

  static getConfigElement() {
    return document.createElement(EDITOR_TAG);
  }

  /**
   * A new card's person: the first in the integration's own order (people
   * in the order they were added), else the first by name.
   */
  static async getStubConfig(hass) {
    try {
      const result = await hass.callWS({ type: `${DOMAIN}/people` });
      const first = (result?.people || []).find((p) => p.attack_entity);
      if (first) return { person: first.attack_entity };
    } catch (_err) {
      /* an older integration */
    }
    const first = listPeople(hass)[0];
    return { person: first ? first.entity_id : "" };
  }

  connectedCallback() {
    this.shadowRoot.addEventListener("click", this._onClick);
    this.shadowRoot.addEventListener("change", this._onChange);
    this.shadowRoot.addEventListener("input", this._onInput);
    this.shadowRoot.addEventListener("toggle", this._onToggle, true);
    for (const type of ["pointerdown", "pointerup", "pointercancel"]) this.shadowRoot.addEventListener(type, this._onPointer);
    this._tick = window.setInterval(() => this._onTick(), 15000);
    this._hass?.connection?.addEventListener?.("ready", this._onReady);
    this._signature = "";
    this._update();
  }

  disconnectedCallback() {
    this.shadowRoot.removeEventListener("click", this._onClick);
    this.shadowRoot.removeEventListener("change", this._onChange);
    this.shadowRoot.removeEventListener("input", this._onInput);
    this.shadowRoot.removeEventListener("toggle", this._onToggle, true);
    for (const type of ["pointerdown", "pointerup", "pointercancel"]) this.shadowRoot.removeEventListener(type, this._onPointer);
    window.clearInterval(this._tick);
    this._tick = null;
    window.clearTimeout(this._apiTimer);
    this._apiTimer = null;
    window.clearTimeout(this._loadTimer);
    this._loadTimer = null;
    this._hass?.connection?.removeEventListener?.("ready", this._onReady);
    this._unsubscribe();
  }

  /* --- Data ----------------------------------------------------------- */

  get _entityId() {
    return this._config?.person || "";
  }

  get _attack() {
    return this._hass?.states?.[this._entityId];
  }

  get _isOpen() {
    return this._attack?.state === "on";
  }

  _state(key) {
    const id = this._entities?.byKey?.[key];
    return id ? this._hass.states[id] : undefined;
  }

  /** True once we know whether the integration has the card API. */
  get _apiKnown() {
    return this._api === true || this._api === false;
  }

  /**
   * Ask whether the integration has the card API. A failure means "not
   * known yet" (Home Assistant may still be starting, or the connection
   * dropped), and it's asked again soon, backing off. Only "unknown
   * command" once Home Assistant is running means an older integration;
   * even then it's asked again now and then, quietly.
   */
  async _detectApi() {
    if (this._api === "checking" || !this._hass) return;
    const before = this._api;
    this._api = "checking";
    window.clearTimeout(this._apiTimer);
    this._apiTimer = null;
    try {
      const result = await this._hass.callWS({ type: `${DOMAIN}/people` });
      // Right after a restart the command answers before the place is
      // loaded: an empty list. Known only once this card's person is in it.
      if (!this._applyPeople(result)) throw Object.assign(new Error("person not listed yet"), { code: "person_missing" });
      this._api = true;
      this._apiTry = 0;
      this._missingSince = 0;
      this._reloadAfterPerson();
    } catch (err) {
      if (err?.code === "person_missing") this._noteMissing();
      const old = err?.code === "unknown_command" && this._hass?.config?.state === "RUNNING";
      this._api = old ? false : before === false ? false : "unknown";
      this._apiTry += 1;
      this._retryApi();
    }
    this._signature = "";
    this._lastOpenId = undefined; // fetch the open entry now that we can
    this._update();
  }

  /**
   * The person wasn't listed. While Home Assistant runs, remember since
   * when: after a minute the card says it can't find them (and keeps asking).
   */
  _noteMissing() {
    if (this._hass?.config?.state !== "RUNNING") {
      this._missingSince = 0;
      return;
    }
    if (!this._missingSince) this._missingSince = Date.now();
  }

  /** True once the person has been missing for a minute while Home Assistant runs. */
  get _personMissing() {
    return Boolean(this._missingSince) && Date.now() - this._missingSince >= MISSING_AFTER_MS;
  }

  /**
   * The person is known: load everything again, so an empty answer from
   * while the place was still loading can't stick.
   */
  _reloadAfterPerson() {
    this._loadTry = 0;
    this._loadUnfinished();
    this._lastOpenId = undefined; // the open entry, on the next update
    if (this._view === "finish") this._loadFinish();
    this._history.stale = true;
    if (this._view === "history") this._loadHistory();
  }

  /** Ask again after 2, 4, 8 … seconds, at most a minute (5 for an old integration). */
  _retryApi() {
    if (!this.isConnected || this._apiTimer) return;
    const cap = this._api === false ? 300 : 60;
    const seconds = Math.min(2 ** Math.max(this._apiTry, 1), cap);
    this._apiTimer = window.setTimeout(() => {
      this._apiTimer = null;
      if (this._api !== true) this._detectApi();
    }, seconds * 1000);
  }

  /**
   * The connection is back (Home Assistant restarted, or the network
   * returned): ask again, then refresh everything the card shows. Typed
   * text and a half-answered check-in live in the card, so they stay.
   */
  _onReconnect() {
    if (!this.isConnected) return;
    this._unsubscribe();
    this._subRetryAt = 0;
    this._subTry = 0;
    if (this._api !== true) {
      this._apiTry = 0;
      this._detectApi();
      return;
    }
    this._refreshAll();
  }

  async _refreshAll() {
    const found = await this._refreshPerson();
    if (!found) {
      // The place isn't loaded again yet: back to "not known", and ask again.
      this._api = "unknown";
      this._apiTry = 0;
      this._noteMissing();
      this._retryApi();
      this._signature = "";
      this._update();
      return;
    }
    this._reloadAfterPerson(); // the open entry is fetched again by the update below
    this._signature = "";
    this._update(); // subscribes again
  }

  /** Pick this card's person from a people reply. True if they're in it. */
  _applyPeople(result) {
    const person = this._findPerson(result);
    if (person) this._person = person;
    return Boolean(person);
  }

  _findPerson(result) {
    const people = result?.people || [];
    const deviceId = this._hass?.entities?.[this._entityId]?.device_id;
    return (
      people.find((p) => p.attack_entity === this._entityId) ||
      people.find((p) => deviceId && p.device_id === deviceId) ||
      null
    );
  }

  /** Ask for the person again. True if they were listed; otherwise keep what we had. */
  async _refreshPerson() {
    if (this._api !== true) return false;
    try {
      return this._applyPeople(await this._hass.callWS({ type: `${DOMAIN}/people` }));
    } catch (_err) {
      return false;
    }
  }

  async _fetchEntry(entryId) {
    return (await this._fetchEntryResult(entryId)).entry;
  }

  /** {entry} when found; {gone: true} when the server says it doesn't exist; {} when it couldn't be asked. */
  async _fetchEntryResult(entryId) {
    if (this._api !== true || !entryId) return { entry: null };
    try {
      const entry = await this._hass.callWS({
        type: `${DOMAIN}/entry`,
        entity_id: this._entityId,
        entry_id: entryId,
      });
      return { entry: entry || null };
    } catch (err) {
      return { entry: null, gone: err?.code === "not_found" };
    }
  }

  /** Live updates when this person's log changes anywhere. */
  async _subscribe() {
    if (this._api !== true || !this.isConnected || !this._entityId) return;
    if (this._subFor === this._entityId) return;
    if (Date.now() < this._subRetryAt) return; // after a failure: wait a little
    const entityId = this._entityId;
    this._subFor = entityId;
    try {
      const unsub = await this._hass.connection.subscribeMessage(
        (event) => this._onLogChanged(event),
        { type: `${DOMAIN}/subscribe`, entity_id: entityId },
      );
      this._subTry = 0;
      if (this._subFor === entityId && this.isConnected) this._unsub = unsub;
      else Promise.resolve(unsub()).catch(() => {});
    } catch (_err) {
      // Try again on a later update or tick, backing off up to a minute.
      if (this._subFor === entityId) this._subFor = null;
      this._subTry += 1;
      this._subRetryAt = Date.now() + Math.min(2 ** this._subTry, 60) * 1000;
    }
  }

  _unsubscribe() {
    const unsub = this._unsub;
    this._unsub = null;
    this._subFor = null;
    if (unsub) {
      try {
        Promise.resolve(unsub()).catch(() => {});
      } catch (_err) {
        /* the connection is already gone */
      }
    }
  }

  _onLogChanged(event) {
    const changed = event?.changed || [];
    if (this._lastOpenId && changed.includes(this._lastOpenId)) this._loadOpenEntry(this._lastOpenId);
    if (this._finish && changed.includes(this._finish.id)) this._loadFinish();
    // The event's current log first, so the load below asks for the right one.
    if (event && "check_in_due" in event && this._person) {
      for (const key of ["check_in_due", "next_check_in", "current_entry_id"]) {
        if (key in event) this._person[key] = event[key];
      }
    }
    this._loadUnfinished();
    this._render();
    const before = this._person?.current_entry_id;
    this._refreshPerson().then((found) => {
      if (found && this._person?.current_entry_id !== before) this._loadUnfinished();
      this._render();
    });
    this._history.stale = true;
    if (this._view === "history") this._loadHistory();
  }

  /** The person's fields (enabled groups only), in the integration's order. */
  get _fields() {
    return this._person?.fields || [];
  }

  _field(key) {
    return this._fields.find((f) => f.key === key);
  }

  get _medications() {
    return this._person?.medications || [];
  }

  /** Whether the integration can add a medication to the person's list. */
  get _canRemember() {
    return Boolean(this._hass?.services?.[DOMAIN]?.add_medication);
  }

  async _call(service, data = {}, { response = false, target = true } = {}) {
    const result = await this._hass.callService(
      DOMAIN,
      service,
      data,
      target ? { entity_id: this._entityId } : undefined,
      false,
      response,
    );
    return response ? result?.response : result;
  }

  /** Run a user action: busy state, a message, then refresh. */
  async _run(fn, success) {
    if (this._busy) return false;
    this._busy = true;
    this._message = null;
    const anchor = this._anchor;
    this._render();
    let ok = false;
    try {
      await fn();
      ok = true;
      this._say(success, false, anchor);
    } catch (err) {
      this._say(errorText(err), true, anchor);
    } finally {
      this._busy = false;
      this._signature = "";
      this._update();
      if (this._isOpen && this._api === true) this._loadOpenEntry(this._lastOpenId);
      if (this._view === "finish") this._loadFinish();
    }
    return ok;
  }

  /**
   * Show a message. On the main screen it goes under History and stays
   * until the next tap. On longer screens it goes next to the control that
   * caused it (anchor: a selector); a success closes its space after
   * MESSAGE_SECONDS, an error stays until the user acts.
   */
  _say(text, error = false, anchor = this._anchor, focus = null) {
    if (!text) {
      this._message = null;
      return;
    }
    // Brought into view once, after layout: an error's field (focus: an
    // id) gets focus; otherwise any message off screen is scrolled to.
    // Announced once, through the card's live regions.
    const message = { text, error, anchor, focus, reveal: true, announce: true, main: false };
    this._message = message;
    if (!error) window.setTimeout(() => this._closeMessage(message), MESSAGE_SECONDS * 1000);
  }

  /** Remove the message without re-rendering (a tap, or the user is typing). */
  _dropMessage() {
    if (!this._message) return;
    this._message = null;
    this.shadowRoot?.querySelector(".message")?.remove();
  }

  /** Note when a finger (or mouse button) is on the card. */
  _onPointer(ev) {
    this._touch = { down: ev.type === "pointerdown", at: Date.now() };
  }

  /**
   * A success on a long screen is done: close its space gently. Things
   * under it move up, so never while a finger is on the card or just
   * after a touch (wait and try again), and keep the page still when the
   * message is above the window.
   */
  _closeMessage(message) {
    if (this._message !== message || message.main) return; // gone, or on the main screen: stays
    if (this._touch?.down || Date.now() - (this._touch?.at || 0) < TOUCH_WAIT_MS) {
      window.setTimeout(() => this._closeMessage(message), TOUCH_WAIT_MS);
      return;
    }
    this._message = null;
    const box = this.shadowRoot.querySelector(".message");
    if (!box) return;
    const parent = box.parentElement;
    const gap = parseFloat(parent ? window.getComputedStyle?.(parent)?.rowGap : 0) || 0;
    const rect = box.getBoundingClientRect?.();
    if (rect && rect.bottom <= 0) {
      // Above the window: remove it and scroll by its space, so nothing
      // the person can see moves.
      const scroller = document.scrollingElement;
      box.remove();
      if (scroller) scroller.scrollTop -= rect.height + gap;
      return;
    }
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (still || !box.animate) {
      box.remove();
      return;
    }
    box.style.overflow = "hidden";
    const animation = box.animate(
      [
        { height: `${box.offsetHeight}px`, opacity: 1, marginTop: "0px" },
        { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px", borderWidth: "0px", marginTop: `${-gap}px` },
      ],
      { duration: CLOSE_MS, easing: "ease-out", fill: "forwards" },
    );
    animation.onfinish = () => box.remove();
  }

  /** True on the main screen: the big button, a short screen. */
  get _onMain() {
    return this._view === "main" && !this._isOpen;
  }

  /**
   * Put the message in the flow (never over a control): on the main screen
   * right under History, elsewhere right after the control (or its row)
   * that caused it. No message, no space.
   */
  _placeMessage(root) {
    const m = this._message;
    if (!m) return;
    // The live regions announce it; the box itself has no role, so it
    // isn't read twice.
    const html = `<div class="message ${m.error ? "error" : ""}">${esc(m.text)}</div>`;
    const stack = root.querySelector("ha-card > .stack");
    const history = this._onMain ? stack?.querySelector('[data-action="history"]') : null;
    // Moved off the main screen without a tap (the attack started on
    // another device, say): a success now closes like any other.
    if (m.main && !history && !m.error) window.setTimeout(() => this._closeMessage(m), MESSAGE_SECONDS * 1000);
    m.main = Boolean(history);
    if (history) {
      history.insertAdjacentHTML("afterend", html);
      return;
    }
    let anchor = null;
    try {
      anchor = m.anchor ? root.querySelector(m.anchor) : null;
    } catch (_err) {
      anchor = null;
    }
    const at = anchor?.closest(".row, .med-row, label, fieldset") || anchor;
    if (at) at.insertAdjacentHTML("afterend", html);
    else stack?.insertAdjacentHTML("afterbegin", html);
  }

  /**
   * Announce a new message. The live regions are part of the card's frame,
   * so they exist before their text is set; the text is set a frame later,
   * after being emptied, so the same words twice are read twice.
   */
  _announce(shell) {
    const m = this._message;
    if (!m) {
      shell.say.textContent = "";
      shell.alert.textContent = "";
      return;
    }
    if (!m.announce) return;
    m.announce = false;
    const region = m.error ? shell.alert : shell.say;
    (m.error ? shell.say : shell.alert).textContent = "";
    region.textContent = "";
    const frame = window.requestAnimationFrame?.bind(window) || ((cb) => window.setTimeout(cb, 16));
    frame(() => {
      if (this._message === m) region.textContent = m.text;
    });
  }

  /* --- Updating ------------------------------------------------------- */

  /** Re-render only when something the card shows has changed. */
  _update() {
    if (!this._config || !this._hass) return;
    this._entities = personEntities(this._hass, this._entityId);
    if (this._api === true) this._subscribe();
    const attack = this._attack;
    const exportAttrs = this._state("last_export")?.attributes || {};
    const watched = ["last_attack", "days_since_last_attack", "attacks_last_30_days"]
      .map((k) => this._state(k)?.state ?? "")
      .concat([exportAttrs.url ?? "", exportAttrs.link_expires ?? ""])
      .join(";");
    const signature = [
      this._view,
      attack?.state,
      JSON.stringify(attack?.attributes || {}),
      watched,
      this._api,
      // The integration's actions arrive a moment after a restart, and
      // some wording and buttons depend on them.
      Object.keys(this._hass.services?.[DOMAIN] || {}).sort().join(","),
      this._hass.locale?.language,
      this._hass.locale?.time_format,
      this._hass.locale?.time_zone,
    ].join("#");
    if (signature === this._signature) return;
    this._signature = signature;

    const openId = attack?.state === "on" ? attack?.attributes?.entry_id || null : null;
    if (openId !== this._lastOpenId) {
      if (openId && openId !== this._openEntry?.entry_id) {
        this._med = { choice: "", other: "", time: null, follow: true, remember: true };
        this._stepEdit = null;
        this._typing = {};
        // Medications or groups may have changed under Reconfigure.
        this._refreshPerson().then(() => this._render());
      }
      this._lastOpenId = openId;
      this._loadOpenEntry(openId);
    }
    const saved = this._state("last_attack")?.state;
    if (saved !== this._lastSaved) {
      this._history.stale = true;
      this._loadUnfinished();
    }
    this._lastSaved = saved;
    if (this._view === "history" && (this._history.stale || !this._history.loaded)) this._loadHistory();
    this._render();
  }

  async _loadOpenEntry(entryId) {
    if (!entryId || this._api !== true) {
      this._openEntry = null;
      return;
    }
    const full = await this._fetchEntry(entryId);
    if (entryId !== this._lastOpenId) return; // a newer one took over
    if (full || !this._openEntry || this._openEntry.entry_id !== entryId) this._openEntry = full;
    if (!full) this._retryLoad(); // couldn't load it: ask again soon
    this._render();
  }

  /* --- Attacks saved before they were closed out ---------------------- */

  /** Remember whether an entry has an end time (for History's marker). */
  _noteEnd(entry) {
    if (entry?.entry_id) this._endKnown.set(entry.entry_id, this._isConcluded(entry));
  }

  /** Why a saved attack still counts as in progress. */
  _openLogText() {
    return this._has("conclude") ? "Saved, but the log isn't concluded yet." : "Saved, but it has no end time yet.";
  }

  /**
   * Whether an entry is the person's current log (the newest that isn't
   * concluded), the one conclude, add_dose and check_in act on. Before
   * 0.0.30 there's no such notion, so any.
   */
  _isCurrent(entryId) {
    const current = this._person?.current_entry_id;
    return current === undefined || current === entryId;
  }

  /** Whether the integration offers one of its actions (newer ones may not be there). */
  _has(service) {
    return Boolean(this._hass?.services?.[DOMAIN]?.[service]);
  }

  /**
   * Whether a saved attack's log is closed. With Conclude (0.0.30), when
   * it's been concluded; before that, when it has an end time.
   */
  _isConcluded(entry) {
    if (!entry) return false;
    if (this._has("conclude")) return Boolean(entry.concluded_at);
    return Boolean(entry.fields?.end_time);
  }

  /** Whether a listed entry is known to have no end time. */
  _notFinished(listed) {
    // If the integration lists it, that's used directly.
    if (listed && this._has("conclude") && "concluded_at" in listed) return !listed.concluded_at;
    if (listed && !this._has("conclude") && "end_time" in listed) return !listed.end_time;
    return this._endKnown.get(listed?.entry_id) === false;
  }

  /**
   * The newest saved attack, if it has no end time. Its onset decides
   * whether it still counts (see _unfinishedNow), checked at each render.
   */
  async _loadUnfinished() {
    if (this._api !== true || !this._entityId) return;
    if (this._unfinishedLoading) {
      this._unfinishedAgain = true;
      return;
    }
    this._unfinishedLoading = true;
    const person = this._entityId;
    try {
      if (this._person && "current_entry_id" in this._person) {
        // The integration names the current log (the newest not concluded,
        // which needn't be the newest saved one): load exactly that.
        await this._loadCurrent(person);
        return;
      }
      // Older integrations: the newest saved entry.
      const response = await this._call(
        "list_entries",
        { people: [person], status: "saved", limit: 1 },
        { response: true, target: false },
      );
      const newest = (response?.entries || []).filter((e) => e.status === "saved").pop();
      let found = null;
      if (newest && unfinishedOnset(newest.onset, new Date())) {
        if (!this._notFinished(newest) && ("concluded_at" in newest || "end_time" in newest)) found = null;
        else {
          const full = await this._fetchEntry(newest.entry_id);
          this._noteEnd(full);
          found = full && !this._isConcluded(full) ? full : null;
        }
      }
      if (person === this._entityId) this._unfinished = found;
      this._loadOk();
    } catch (_err) {
      // Keep what we had, and ask again soon.
      this._loadFailed();
    } finally {
      this._unfinishedLoading = false;
      if (this._unfinishedAgain) {
        this._unfinishedAgain = false;
        this._loadUnfinished();
      } else this._render();
    }
  }

  /**
   * Load the log current_entry_id names. Not found: ask for the person
   * again and go by the new answer (once; then on the next retry).
   */
  async _loadCurrent(person, again = true) {
    const current = this._person?.current_entry_id || null;
    if (!current) {
      if (person === this._entityId) this._unfinished = null;
      this._checkedCurrent = null;
      this._loadOk();
      return;
    }
    const { entry, gone } = await this._fetchEntryResult(current);
    if (person !== this._entityId) return;
    if (gone) {
      if (this._unfinished?.entry_id === current) this._unfinished = null;
      if (again && (await this._refreshPerson()) && this._person?.current_entry_id !== current) {
        await this._loadCurrent(person, false);
      } else this._loadFailed();
      return;
    }
    if (!entry) {
      this._loadFailed(); // couldn't ask: keep what we had
      return;
    }
    this._noteEnd(entry);
    this._unfinished = this._isConcluded(entry) ? null : entry;
    this._checkedCurrent = current;
    this._loadOk();
  }

  _loadOk() {
    this._loadTry = 0;
    this._loadFailSince = 0;
    if (this._waitingForCurrent) this._retryLoad(); // an older integration's list missed it
  }

  _loadFailed() {
    if (!this._loadFailSince) this._loadFailSince = Date.now();
    this._retryLoad();
  }

  /**
   * The integration says the person has a log that isn't concluded
   * (current_entry_id), but the card hasn't loaded it yet. The start
   * button waits meanwhile, but never more than a minute of failures:
   * someone having a migraine must never be locked out.
   */
  get _waitingForCurrent() {
    const current = this._api === true ? this._person?.current_entry_id : null;
    if (!current || this._isOpen) return false;
    if (this._unfinished?.entry_id === current || this._checkedCurrent === current) return false;
    if (this._loadFailSince && Date.now() - this._loadFailSince >= HOLD_START_MS) return false;
    return true;
  }

  /** Load the log in progress again after 2, 4, 8 … seconds (at most a minute), checking the person too. */
  _retryLoad() {
    if (!this.isConnected || this._loadTimer) return;
    this._loadTry += 1;
    const seconds = Math.min(2 ** this._loadTry, 60);
    this._loadTimer = window.setTimeout(async () => {
      this._loadTimer = null;
      if (this._api !== true) return;
      await this._refreshPerson();
      this._loadUnfinished();
      if (this._isOpen && this._lastOpenId && !this._openEntry) this._loadOpenEntry(this._lastOpenId);
      if (this._view === "finish" && this._finish && !this._finish.entry) this._loadFinish();
    }, seconds * 1000);
  }

  /** The not-closed-out attack the main screen offers, if any, right now. */
  get _unfinishedNow() {
    const entry = this._unfinished;
    if (!entry || this._isConcluded(entry) || this._isOpen || !this._field("end_time")) return null;
    return unfinishedOnset(entry.onset, new Date()) ? entry : null;
  }

  /** Open the Finish screen (Next steps) for a saved attack. */
  _openFinish(entryId, known = null) {
    this._finish = { id: entryId, entry: known?.entry_id === entryId ? known : null, from: this._view };
    this._med = { choice: "", other: "", time: null, follow: true, remember: true };
    this._stepEdit = null;
    this._clearTyping("f-");
    this._view = "finish";
    this._signature = "";
    this._update();
    this._loadFinish();
  }

  async _loadFinish() {
    const id = this._finish?.id;
    if (!id) return;
    const { entry: full, gone } = await this._fetchEntryResult(id);
    if (this._finish?.id !== id) return;
    if (gone) {
      // Deleted elsewhere: back to where it was opened from.
      if (this._unfinished?.entry_id === id) this._unfinished = null;
      this._closeFinish();
      this._say("That attack was deleted in another window.", false, null);
      this._render();
      return;
    }
    if (full) {
      this._finish.entry = full;
      this._noteEnd(full);
      if (this._unfinished?.entry_id === id) this._unfinished = full;
    } else {
      // Couldn't ask (connection, or still loading): keep what's shown, ask again.
      if (!this._finish.entry) this._finish.retrying = true;
      this._retryLoad();
    }
    this._render();
  }

  /** Leave the Finish screen, back to where it was opened from. */
  _closeFinish() {
    const from = this._finish?.from === "history" ? "history" : "main";
    this._finish = null;
    this._stepEdit = null;
    this._clearTyping("f-");
    this._view = from;
    if (from === "history") this._history.stale = true;
    this._signature = "";
    this._update();
    this._loadUnfinished();
  }

  /**
   * What the attack screen is showing: the open attack ("o": changes go
   * through start's follow-up actions) or a saved one on the Finish
   * screen ("f": changes go through edit_entry).
   */
  _ctx() {
    if (this._view === "finish") {
      const entry = this._finish?.entry || null;
      return {
        finish: true,
        id: this._finish?.id,
        entry,
        onset: parseTime(entry?.onset),
        ended: parseTime(entry?.fields?.end_time),
        scope: "f",
      };
    }
    const attrs = this._attack?.attributes || {};
    return {
      finish: false,
      id: this._lastOpenId,
      entry: this._openEntry,
      onset: parseTime(attrs.onset),
      ended: parseTime(attrs.end_time),
      scope: "o",
      summary: attrs.summary,
      summaryOnset: attrs.onset,
    };
  }

  /**
   * Record when the headache eased, on the open attack (update) or a saved
   * one (edit_entry). With 0.0.30, also how: now, earlier or slept_off.
   */
  _setEased(when, source) {
    const data = { end_time: when.toISOString() };
    if (this._has("conclude")) data.end_time_source = source === "slept_off" ? "slept_it_off" : "user";
    return this._view === "finish" ? this._editFinish(data) : this._call("update", data);
  }

  /**
   * Conclude migraine log: ends the log whether or not the headache has
   * eased. Without the conclude action (before 0.0.30), the open attack is
   * saved as before.
   */
  _conclude() {
    const ctx = this._ctx();
    const finishing = ctx.finish;
    if (!this._has("conclude")) {
      if (!finishing) this._run(() => this._call("save"), "Migraine log concluded.");
      return;
    }
    this._run(() => this._concludeWork(), "Migraine log concluded.");
  }

  /**
   * What Conclude does (with the conclude action): end the person's newest
   * log that isn't concluded, and leave the Finish screen if it was that
   * log. Every change on the open or Finish screen is saved as it's made,
   * so nothing unsaved is lost. Used by Conclude and Send and conclude.
   */
  async _concludeWork() {
    const ctx = this._ctx();
    await this._call("conclude");
    if (ctx.finish) {
      if (this._unfinished?.entry_id === ctx.id) this._unfinished = null;
      this._closeFinish();
    }
  }

  /** edit_entry on the attack being finished. */
  _editFinish(data) {
    return this._call("edit_entry", { entry_id: this._finish.id, ...data });
  }

  /* --- Check-ins (integration 0.0.30) --------------------------------- */

  /**
   * The person's next check-in ({kind, due_at, entry_id, ...}) from the
   * people data (kept current by the subscription), else the entry's.
   */
  _checkInNext() {
    if (!this._has("check_in")) return null;
    const entries = [this._finish?.entry, this._openEntry, this._unfinished];
    return this._person?.check_in_due || entries.find((e) => e?.check_in_due)?.check_in_due || null;
  }

  /** Whether the next check-in is due now; if not, when (and whether quiet hours deferred it). */
  _checkInState(now = new Date()) {
    const due = this._checkInNext();
    const next = due || this._person?.next_check_in || null;
    if (!next) return null;
    const dueAt = parseTime(next.due_at);
    return { next, dueAt, due: Boolean(due) && (!dueAt || dueAt <= now), deferred: this._afterQuiet(dueAt) };
  }

  /**
   * Whether a check-in time was moved to the end of quiet hours (the
   * integration moves a time inside them to their end: quiet_end, HH:MM).
   */
  _afterQuiet(dueAt) {
    const end = this._person?.quiet_end;
    if (!dueAt || !end) return false;
    const haZone = this._hass?.config?.time_zone || undefined;
    return toInput(dueAt, haZone).slice(11, 16) === String(end).slice(0, 5);
  }

  /** The check-in prompt (when one is due or asked for), or the quiet-hours note. */
  _renderCheckInArea() {
    if (!this._has("check_in")) return "";
    const state = this._checkInState();
    if (state && !state.due) this._renderAt(state.dueAt); // show it when it's due
    if (state?.due) return this._renderCheckIn(state.next.kind);
    if (this._checkInManual) return this._renderCheckIn("manual");
    if (state?.dueAt) {
      const when = this._startedText(state.dueAt).replace(/^Started /, "");
      return `<p class="hint" id="checkin-next">Next check-in ${esc(when)}${state.deferred ? " (after quiet hours)" : ""}</p>`;
    }
    return "";
  }

  _renderCheckIn(rawKind) {
    const kind = checkInKind(rawKind);
    const draft = this._checkIn;
    const chips = (name, legend, choices, value) => `<fieldset>
  <legend>${esc(legend)}</legend>
  <div class="chips">${choices
    .map(
      ([v, label], i) => `<label class="chip"><input type="radio" name="${name}" id="${name}-${i}" value="${v}" data-field="${name}"
        ${value === v ? "checked" : ""}><span>${esc(label)}</span></label>`,
    )
    .join("")}</div>
</fieldset>`;
    const nextDay = kind === "next_day";
    const ready = draft.pain && draft.function && (!nextDay || draft.back);
    const offer = this._concludeOffer(kind);
    this._offerNow = offer;
    return `<section class="checkin" id="checkin" aria-labelledby="ci-h">
  <h3 id="ci-h">${esc(CHECK_IN_TITLES[kind])}</h3>
  ${chips("ci-pain", "Pain now", PAIN_CHOICES, draft.pain)}
  ${chips("ci-function", "How are you functioning?", FUNCTION_CHOICES, draft.function)}
  ${
    nextDay
      ? `${chips("ci-back", "Back to normal?", BACK_CHOICES, draft.back)}
  <label for="ci-note">Note <span class="hint">(optional)</span>
    <textarea id="ci-note" data-field="ci-note" maxlength="500">${esc(draft.note)}</textarea>
  </label>`
      : ""
  }
  <div class="row">
    <button class="primary" data-action="check-in-send" ${ready && !this._busy ? "" : "disabled"}>Send</button>
    ${kind === "manual" ? `<button class="quiet" data-action="check-in-cancel" ${this._disabled()}>Cancel</button>` : ""}
  </div>
  ${
    offer
      ? `<div class="conclude-offer" id="ci-offer">
    <p>Would you like to conclude this migraine log?</p>
    <button class="block" data-action="check-in-conclude" ${ready && !this._busy ? "" : "disabled"}>Send and conclude</button>
  </div>`
      : ""
  }
</section>`;
  }

  /**
   * Offer "Send and conclude" under Send (so Send and Cancel never move):
   * only for pain None and function Normal (and, on the next-day
   * check-in, not "Not yet" back to normal), only with both actions, and
   * only when the check-in and conclude act on the same log: the person's
   * newest log that isn't concluded.
   */
  _concludeOffer(kind) {
    const draft = this._checkIn;
    if (draft.pain !== "none" || draft.function !== "normal") return false;
    if (checkInKind(kind) === "next_day" && draft.back === "not_yet") return false;
    if (!this._has("check_in") || !this._has("conclude")) return false;
    const current = this._person?.current_entry_id;
    if (!current) return false;
    const state = this._checkInState();
    if (state?.due && state.next?.entry_id && state.next.entry_id !== current) return false;
    return true;
  }

  /** Past check-ins as a short timeline, oldest first. */
  _renderCheckIns(entry) {
    const list = entry?.checkins || entry?.check_ins || [];
    if (!list.length) return "";
    const onset = parseTime(entry.onset);
    const rows = list
      .map((c) => `<li>${esc(checkInLine(c, onset))}${c.note ? `<br><span class="hint">${esc(c.note)}</span>` : ""}</li>`)
      .join("");
    return `<div><h3>Check-ins</h3><ul class="recent" aria-label="Check-ins">${rows}</ul></div>`;
  }

  /** Send the check-in: one tap per answer, then Send. */
  _sendCheckIn() {
    this._run(() => this._checkInWork(), "Check-in sent. Thank you.");
  }

  /**
   * Send and conclude: the check-in first (with its note and back to
   * normal), then what Conclude does. If the check-in fails, nothing is
   * concluded and the answers stay. If the check-in is sent but conclude
   * fails, the answers are cleared (so it can't be sent twice) and the
   * message says so. A second tap does nothing while the first runs.
   */
  _sendCheckInAndConclude() {
    if (this._busy) return;
    this._run(async () => {
      await this._checkInWork();
      try {
        await this._concludeWork();
      } catch (err) {
        throw new Error(`Check-in sent, but the migraine log isn't concluded: ${errorText(err)}`);
      }
    }, "Check-in sent. Migraine log concluded.");
  }

  /** The check-in itself; the answers are cleared only once it's sent. */
  async _checkInWork() {
    const state = this._checkInState();
    const manual = !state?.due;
    const kind = manual ? "manual" : state.next.kind;
    const draft = this._checkIn;
    // check_in goes to the person's current log (the newest not concluded).
    const data = { pain: draft.pain, function: draft.function, kind };
    if (checkInKind(kind) === "next_day") {
      data.back_to_normal = draft.back;
      if (draft.note.trim()) data.note = draft.note.trim();
    }
    await this._call("check_in", data);
    this._checkIn = emptyCheckIn();
    this._checkInManual = false;
    if (this._person) this._person.check_in_due = null; // until the integration says what's next
    await this._refreshPerson();
  }

  /* --- Rendering ------------------------------------------------------ */

  _render() {
    if (!this._config || !this._hass) return;
    this._offerNow = false; // set again if a check-in shows the conclude offer
    const root = this.shadowRoot;
    // Keep focus and caret across a re-render.
    const active = root.activeElement;
    const focusKey = focusSelector(active);
    let caret = null;
    try {
      if (active && typeof active.selectionStart === "number") caret = [active.selectionStart, active.selectionEnd];
    } catch (_err) {
      caret = null;
    }

    let body;
    const starting = this._hass?.config?.state && this._hass.config.state !== "RUNNING";
    const noEntity = !this._entities || !this._attack;
    if (!noEntity) this._entityMissingSince = 0;
    else if (!this._entityMissingSince) this._entityMissingSince = Date.now();
    // Just after a restart the entity can be missing for a moment: wait a little before "Can't find".
    const justMissing = noEntity && Date.now() - this._entityMissingSince < ENTITY_GRACE_MS;
    if (!this._entityId) body = this._renderSetup("Pick a person in the card's settings.");
    else if (((noEntity || !this._apiKnown) && starting) || justMissing) {
      body = this._renderSetup("Connecting to Migraine Barometer…");
    } else if (!this._entities || !this._attack || (this._api !== true && this._personMissing)) {
      body = this._renderSetup(
        `Can't find the Migraine Barometer person for <code>${esc(this._entityId)}</code>. ` +
          "Pick the person again in the card's settings.",
      );
    } else if (this._attack.state === "unavailable") {
      body = this._renderSetup(
        `${esc(this._entities.name)}'s log isn't available right now. Check Settings > Devices &amp; services.`,
      );
    } else if (this._view === "history") body = this._renderHistory();
    else if (this._view === "finish") body = this._renderCheckInArea() + this._renderFinish();
    else if (this._isOpen) body = this._renderCheckInArea() + this._renderOpen();
    else body = this._renderCheckInArea() + this._renderIdle();

    const old =
      this._api === false
        ? `<p class="hint">Some features need Migraine Barometer 0.1.0 or later. Update the integration to see every detail.</p>`
        : "";
    // Only the card's inside is redrawn. Making a new <ha-card> each time
    // left the page one frame without the card's content (until ha-card
    // drew itself again), so the page shrank and the browser jumped to
    // the top.
    const shell = this._shell(root);
    const scroller = document.scrollingElement;
    const scrollTop = scroller?.scrollTop;
    const height = shell.stack.offsetHeight;
    if (height) shell.stack.style.minHeight = `${height}px`; // no shrink mid-redraw
    shell.card.setAttribute("aria-busy", String(this._busy));
    shell.stack.innerHTML = `${old}${body}`;
    shell.live.textContent = this._busy ? "Working…" : "";
    // The conclude offer under a check-in: announced once when it appears.
    const offerShown = Boolean(this._offerNow);
    if (offerShown && !this._offerWas && !this._busy) {
      const frame = window.requestAnimationFrame?.bind(window) || ((cb) => window.setTimeout(cb, 16));
      frame(() => {
        shell.live.textContent = "You can also conclude this migraine log: Send and conclude is below Send.";
      });
    }
    this._offerWas = offerShown;
    shell.dialogs.innerHTML = this._renderDialog();
    this._placeMessage(root);
    this._announce(shell);
    if (scroller && scrollTop !== undefined && scroller.scrollTop !== scrollTop) scroller.scrollTop = scrollTop;
    this._afterLayout(() => {
      shell.stack.style.minHeight = "";
    });

    if (active) {
      // Keep focus where it was, so keyboard and screen-reader users aren't
      // sent back to the top of the page after each tap. If that control
      // is gone (the screen changed), move to the new screen's heading.
      const el =
        (focusKey && root.querySelector(focusKey)) ||
        root.querySelector("h2") ||
        root.querySelector('[data-action="start"]');
      if (el) {
        el.focus({ preventScroll: true });
        if (caret) {
          try {
            el.setSelectionRange(caret[0], caret[1]);
          } catch (_err) {
            /* not a text box */
          }
        }
      }
    }
    const dialog = root.querySelector("dialog");
    if (dialog) {
      dialog.addEventListener("cancel", () => this._cancelDialog());
      dialog.showModal?.();
    } else if (this._message?.reveal) {
      // Only once the redraw has been laid out, or the scroll is measured
      // against a page that isn't its full height yet.
      this._afterLayout(() => this._revealError(root));
    }
  }

  /** The card's frame, made once: style, ha-card, its body and live region. */
  _shell(root) {
    if (!this._frame || this._frame.root !== root || !root.contains(this._frame.card)) {
      root.innerHTML = `<style>${STYLES}</style>
<ha-card>
  <div class="stack"></div>
  <div class="visually-hidden" aria-live="polite"></div>
  <div class="visually-hidden" aria-live="polite" data-live="say"></div>
  <div class="visually-hidden" role="alert" data-live="alert"></div>
</ha-card>
<div class="dialogs"></div>`;
      this._frame = {
        root,
        card: root.querySelector("ha-card"),
        stack: root.querySelector("ha-card > .stack"),
        live: root.querySelector("ha-card > [aria-live]"),
        say: root.querySelector('[data-live="say"]'),
        alert: root.querySelector('[data-live="alert"]'),
        dialogs: root.querySelector(".dialogs"),
      };
    }
    return this._frame;
  }

  /** Run fn after the browser has laid out and painted (two frames). */
  _afterLayout(fn) {
    const frame = window.requestAnimationFrame?.bind(window) || ((cb) => window.setTimeout(cb, 16));
    frame(() => frame(fn));
  }

  /**
   * A new error is never left off screen: focus its field (the first
   * invalid one) and scroll it to the middle, or else scroll the message
   * into view if it's outside the window. Once per error.
   */
  _revealError(root) {
    const m = this._message;
    if (!m?.reveal) return;
    m.reveal = false;
    const field = m.focus ? root.getElementById?.(m.focus) || root.querySelector(`#${CSS.escape(m.focus)}`) : null;
    if (field) {
      field.focus({ preventScroll: true });
      field.scrollIntoView?.({ block: "center" });
      return;
    }
    const box = root.querySelector(".message");
    if (!box) return;
    const rect = box.getBoundingClientRect?.();
    const height = window.innerHeight || document.documentElement?.clientHeight || 0;
    if (!rect || rect.top < 0 || rect.bottom > height) box.scrollIntoView?.({ block: "center" });
  }

  _renderSetup(text) {
    return `<h2 tabindex="-1">Migraine Barometer</h2><p>${text}</p>`;
  }

  /** While an action runs, controls say so but stay focusable. */
  _disabled() {
    return this._busy ? 'aria-disabled="true"' : "";
  }

  _renderIdle() {
    const name = esc(this._entities.name);
    if (!this._apiKnown || this._waitingForCurrent) {
      // A saved log may exist: no new one until we know.
      return `
<section>
  <button class="start" data-action="start" disabled aria-describedby="start-who">
    ${HEAD_ICON}
    <span>I'm having a migraine</span>
  </button>
  <p id="start-who" class="muted" role="status">${name} · Connecting to Migraine Barometer…</p>
  <button data-action="history" disabled>History</button>
</section>`;
    }
    const days = this._state("days_since_last_attack");
    const daysNum = Number(days?.state);
    const line =
      days && days.state !== "unknown" && days.state !== "unavailable" && !Number.isNaN(daysNum)
        ? `${daysNum} ${daysNum === 1 ? "day" : "days"} since the last attack`
        : "No attacks logged yet";
    const unfinished = this._unfinishedNow;
    if (unfinished) {
      const onset = parseTime(unfinished.onset);
      this._renderAt(new Date(onset.getTime() + UNFINISHED_HOURS * 3600 * 1000)); // back to normal then
      const started = this._startedText(onset);
      return `
<section>
  <button class="start progress" data-action="finish" data-entry="${esc(unfinished.entry_id)}" ${this._disabled()}
    aria-describedby="start-who">
    <span>Migraine in progress</span>
    <span class="sub">${esc(started)}</span>
    <span class="sub">Tap to add more information</span>
  </button>
  <p id="start-who" class="muted">${name} · ${this._has("conclude") ? "saved, but the log isn't concluded yet" : "saved, but not closed out yet: it has no end time"}</p>
  <button data-action="ask-start-new" ${this._disabled()}>Start a new attack</button>
  <p class="big">${esc(line)}</p>
  <button data-action="history" ${this._disabled()}>History</button>
</section>`;
    }
    return `
<section>
  <button class="start" data-action="start" ${this._disabled()} aria-describedby="start-who">
    ${HEAD_ICON}
    <span>I'm having a migraine</span>
  </button>
  <p id="start-who" class="muted">${name} · starts now and records the conditions</p>
  <p class="big">${esc(line)}</p>
  <button data-action="history" ${this._disabled()}>History</button>
</section>`;
  }

  /** "Started 7:05 AM", with the day when it wasn't today. */
  _startedText(onset) {
    if (!onset) return "";
    const tz = timeZoneOf(this._hass);
    const today = toInput(new Date(), tz).slice(0, 10) === toInput(onset, tz).slice(0, 10);
    return `Started ${today ? fmtTime(this._hass, onset) : fmtDayTime(this._hass, onset)}`;
  }

  /* --- Field inputs (shared by the open attack and History) ----------- */

  /**
   * One field's input. scope "o" (open attack: each change is saved
   * straight away) or "h" (History: a draft until Save changes).
   */
  _fieldHtml(scope, field, value) {
    const key = field.key;
    const id = `${scope}-${key}`;
    const data = `data-scope="${scope}" data-key="${esc(key)}" data-kind="${esc(field.kind)}"`;
    const hint = fieldHint(key);
    const hintHtml = hint ? `<span class="hint" id="${id}-hint">${esc(hint)}</span>` : "";
    const described = hint ? `aria-describedby="${id}-hint"` : "";
    const tz = timeZoneOf(this._hass);
    const clear = (label) =>
      `<button class="small quiet" data-action="clear-field" ${data} aria-label="Clear ${esc(label)}" ${this._disabled()}>Clear</button>`;

    switch (field.kind) {
      case "boolean":
      case "select": {
        const options =
          field.kind === "boolean"
            ? [["true", "Yes"], ["false", "No"]]
            : (field.options || []).map((o) => [o, optionLabel(key, o)]);
        const current = value === true ? "true" : value === false ? "false" : (value ?? "");
        const chips = [["", "Not recorded"], ...options]
          .map(
            ([v, label], i) => `<label class="chip"><input type="radio" name="${id}" id="${id}-${i}" value="${esc(v)}" ${data}
              ${String(current) === v ? "checked" : ""}><span>${esc(label)}</span></label>`,
          )
          .join("");
        return `<fieldset ${described}><legend>${esc(fieldLabel(key))}</legend>${hintHtml}<div class="chips">${chips}</div></fieldset>`;
      }
      case "multiselect": {
        const picked = Array.isArray(value) ? value : [];
        const chips = (field.options || [])
          .map(
            (o, i) => `<label class="chip"><input type="checkbox" name="${id}" id="${id}-${i}" value="${esc(o)}" ${data}
              ${picked.includes(o) ? "checked" : ""}><span>${esc(optionLabel(key, o))}</span></label>`,
          )
          .join("");
        return `<fieldset ${described}><legend>${esc(fieldLabel(key))}</legend>${hintHtml}<div class="chips">${chips}</div></fieldset>`;
      }
      case "number": {
        const min = field.min ?? 0;
        const max = field.max ?? 10;
        const step = field.step ?? 1;
        if (max - min <= 10 && step === 1) {
          const shown = isEmpty(value) ? "Not set" : `${value}/${max}`;
          return `<label for="${id}">${esc(fieldLabel(key))}${hintHtml}
  <span class="severity"><input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${isEmpty(value) ? min : esc(value)}" ${data} ${described}
    aria-valuetext="${isEmpty(value) ? "Not set" : `${esc(value)} out of ${max}`}">
  <output for="${id}">${esc(shown)}</output>${isEmpty(value) ? "" : clear(fieldLabel(key))}</span>
</label>`;
        }
        const typed = this._typing[id];
        return `<label for="${id}">${esc(fieldLabel(key))}${hintHtml}
  <span class="unit"><input id="${id}" type="number" inputmode="decimal" min="${min}" max="${max}" step="${step}"
    value="${esc(typed ?? value ?? "")}" ${data} ${described}>${field.unit ? `<span>${esc(field.unit)}</span>` : ""}</span>
</label>`;
      }
      case "time": {
        const date = parseTime(value);
        return `<label for="${id}">${esc(fieldLabel(key))}${hintHtml}
  <span class="with-clear"><input id="${id}" type="datetime-local" value="${esc(toInput(date, tz))}" max="${esc(toInput(new Date(), tz))}" ${data} ${described}>
  ${date ? clear(fieldLabel(key)) : ""}</span>
</label>`;
      }
      case "text":
      default: {
        const typed = this._typing[id];
        const saveHint = scope === "h" ? "" : "Saved when you leave the box.";
        const hints = [hint, saveHint].filter(Boolean).join(" ");
        return `<label for="${id}">${esc(fieldLabel(key))}${hints ? `<span class="hint" id="${id}-hint">${esc(hints)}</span>` : ""}
  <textarea id="${id}" maxlength="${field.max_length ?? 2000}" ${data} ${hints ? `aria-describedby="${id}-hint"` : ""}>${esc(typed ?? value ?? "")}</textarea>
</label>`;
      }
    }
  }

  /** The person's other fields, grouped, each group folded away. */
  _groupedFields(scope, values, skip, prefix) {
    const groups = new Map();
    for (const field of this._fields) {
      if (skip.has(field.key)) continue;
      if (!groups.has(field.group)) groups.set(field.group, []);
      groups.get(field.group).push(field);
    }
    return [...groups.entries()]
      .map(([group, fields]) => {
        const sectionId = `${prefix}-${group}`;
        const filled = fields.filter((f) => !isEmpty(values[f.key])).length;
        const count = filled ? ` · ${filled} recorded` : "";
        return `<details data-section="${sectionId}" ${this._openSections.has(sectionId) ? "open" : ""}>
  <summary>${esc(GROUP_LABELS[group] || group)}<span class="hint">&nbsp;${esc(count)}</span></summary>
  <div class="stack">${fields.map((f) => this._fieldHtml(scope, f, values[f.key])).join("")}</div>
</details>`;
      })
      .join("");
  }

  /* --- The open attack ------------------------------------------------ */

  /** A saved attack that isn't closed out: the attack screen, Next steps and all. */
  _renderFinish() {
    const name = esc(this._entities.name);
    const back = `<div class="nav"><button class="quiet" data-action="finish-done" aria-label="Back to ${name}'s ${this._finish?.from === "history" ? "history" : "main screen"}">← Back</button></div>`;
    if (!this._finish?.entry) {
      // A deleted attack goes straight back (see _loadFinish); this only waits.
      return this._finish?.retrying
        ? `${back}<p role="status">Couldn't load the attack yet. Trying again…</p>`
        : `${back}<p role="status">Loading the attack…</p>`;
    }
    return `${back}${this._renderOpen(this._ctx())}`;
  }

  _renderOpen(ctx = this._ctx()) {
    const hass = this._hass;
    const { onset, ended, scope } = ctx;
    const entry = ctx.entry;
    const summary = entry ? entrySummary(hass, entry) : localizeSummary(hass, ctx.summary, ctx.summaryOnset);
    const heading = ended
      ? `Headache eased at ${esc(fmtTime(hass, ended))} — conclude the log when you're ready`
      : ctx.finish
        ? "Migraine in progress"
        : "Attack in progress";
    const tz = timeZoneOf(hass);
    const now = new Date();
    const values = entry?.fields || {};
    const name = esc(this._entities.name);

    // Medication
    const meds = this._medications;
    const noMeds =
      this._api === true && !meds.length
        ? `<p class="hint">No medications are set up for ${name}. Add them under Settings > Devices &amp; services > Migraine Barometer > ${name} > Reconfigure. You can still type one: pick "Another medication…".</p>`
        : "";
    const choice = this._med.choice || (meds.length ? "" : OTHER);
    const options = [
      meds.length ? `<option value="" ${choice === "" ? "selected" : ""}>Pick a medication…</option>` : "",
      ...meds.map((m) => `<option value="${esc(m)}" ${choice === m ? "selected" : ""}>${esc(m)}</option>`),
      `<option value="${OTHER}" ${choice === OTHER ? "selected" : ""}>Another medication…</option>`,
    ].join("");
    const medTime = this._med.follow ? now : this._med.time || now;
    const canLog = (choice && choice !== OTHER) || (choice === OTHER && this._med.other.trim());
    // Doses so far, each with how long ago: what a second dose depends on.
    const taken = (entry?.medications || [])
      .map((m) => {
        const time = parseTime(m.time);
        return `<li>${esc(m.name)} · ${esc(fmtTime(hass, time))}${
          time ? ` <span class="ago" data-time="${esc(m.time)}">(${esc(agoText(time, now))})</span>` : ""
        }</li>`;
      })
      .join("");

    // Quick details
    const severity = this._field("headache_severity");
    const notes = this._field("notes");
    const more = this._groupedFields(scope, values, QUICK_FIELDS, scope);
    const remember =
      choice === OTHER
        ? this._canRemember
          ? `<label class="inline" for="med-remember"><input id="med-remember" data-field="med-remember" type="checkbox" ${this._med.remember ? "checked" : ""}>
    <span>Remember for next time <span class="hint">(adds it to ${name}'s list)</span></span></label>`
          : `<p class="hint">To keep it as an option, add it to ${name}'s list under Reconfigure.</p>`
        : "";

    return `
<section>
  <div class="status" role="status">
    <h2 tabindex="-1">${heading}</h2>
    ${onset ? `<p>${esc(ctx.finish ? this._startedText(onset) : `Started at ${fmtTime(hass, onset)}`)}</p>` : ""}
    ${ctx.finish && !this._isConcluded(entry) ? `<p><span class="badge">In progress</span> ${esc(this._openLogText())}</p>` : ""}
    ${summary ? `<p class="muted">${esc(summary)}</p>` : ""}
  </div>
  ${this._renderCheckIns(entry)}
  ${
    this._has("check_in") && !this._checkInManual && !this._checkInState()?.due
      ? `<button class="small quiet" data-action="check-in-manual" ${this._disabled()}>Check in now</button>`
      : ""
  }
  ${this._renderSteps(values, ended, ctx)}
</section>
<section aria-labelledby="med-h">
  <h3 id="med-h">Medication</h3>
  ${noMeds}
  ${taken ? `<ul class="recent" aria-label="Taken so far">${taken}</ul>` : ""}
  <label for="med-choice">Which medication
    <select id="med-choice" data-field="med-choice" ${this._disabled()}>${options}</select>
  </label>
  ${
    choice === OTHER
      ? `<label for="med-other">Medication name
    <input id="med-other" data-field="med-other" type="text" maxlength="100" autocomplete="off" value="${esc(this._med.other)}">
  </label>`
      : ""
  }
  ${remember}
  <label for="med-time">Taken at
    <span class="hint" id="med-time-hint">${this._med.follow ? FOLLOW_HINT : "As set"}</span>
    <input id="med-time" data-field="med-time" type="datetime-local" aria-describedby="med-time-hint"
      value="${esc(toInput(medTime, tz))}" max="${esc(toInput(now, tz))}">
  </label>
  <button class="primary" data-action="medication" ${canLog && !this._busy ? "" : "disabled"}>Took medication</button>
</section>
<section aria-labelledby="more-h">
  <h3 id="more-h">How it's going</h3>
  ${severity ? this._fieldHtml(scope, severity, values.headache_severity) : ""}
  ${notes ? this._fieldHtml(scope, notes, values.notes) : ""}
  ${more ? `<h3>More details</h3>${more}` : ""}
</section>`;
  }

  /**
   * The open attack's next steps, the current one highlighted: aura ended,
   * attack over (when the person's fields include an end time), then Save.
   */
  _renderSteps(values, ended, ctx = this._ctx()) {
    const hass = this._hass;
    const tz = timeZoneOf(hass);
    const aura = parseTime(ctx.entry?.aura_end);
    const auraFromSummary = !ctx.finish && !ctx.entry && /Aura ended/.test(ctx.summary || "");
    const noAura = values.aura_side === "none";
    const auraDone = Boolean(aura) || noAura || auraFromSummary;
    const endField = this._field("end_time");
    const endDone = Boolean(ended);
    const current = !auraDone ? "aura" : endField && !endDone ? "end" : "save";
    const busy = this._disabled();

    const editor = (step, done) => {
      if (this._stepEdit !== step) return "";
      return `<div class="stack">
  <label for="step-time">${step === "aura" ? "When did the aura end?" : "When did the headache ease?"}
    <input id="step-time" data-field="step-time" type="datetime-local" value="${esc(this._stepValue || "")}" max="${esc(toInput(new Date(), tz))}">
  </label>
  <div class="row">
    <button class="primary" data-action="step-save" data-step="${step}" ${busy}>Save time</button>
    ${done ? `<button class="danger" data-action="step-clear" data-step="${step}" ${busy}>Clear</button>` : ""}
    <button class="quiet" data-action="step-cancel" ${busy}>Cancel</button>
  </div>
</div>`;
    };
    const step = (key, n, title, done, status, buttons, help = "") => {
      const isCurrent = current === key;
      return `<li class="step ${done ? "done" : ""} ${isCurrent ? "current" : ""}" ${isCurrent ? 'aria-current="step"' : ""}>
  <div class="step-head"><span class="mark" aria-hidden="true">${done ? "✓" : n}</span>
    <span><strong>${title}</strong><br><span class="hint">${esc(status)}</span></span></div>
  ${help ? `<p class="hint">${esc(help)}</p>` : ""}
  ${this._stepEdit === key ? editor(key, done) : `<div class="row">${buttons(isCurrent)}</div>`}
</li>`;
    };

    const items = [];
    let n = 1;
    items.push(
      step(
        "aura",
        n++,
        "Aura ended",
        auraDone,
        aura ? `At ${fmtTime(hass, aura)}` : noAura ? "No aura this time" : auraDone ? "Recorded" : "Not yet",
        (isCurrent) =>
          noAura && !aura
            ? `<button class="small" data-action="no-aura-undo" ${busy}>Undo "no aura"</button>`
            : auraDone
              ? `<button class="small" data-action="step-edit" data-step="aura" ${busy}>Change</button>`
              : `<button class="${isCurrent ? "primary" : ""}" data-action="aura-ended" ${busy}>Aura ended now</button>
    <button class="small" data-action="step-edit" data-step="aura" ${busy}>Earlier…</button>
    ${this._field("aura_side") ? `<button class="small quiet" data-action="no-aura" ${busy}>No aura</button>` : ""}`,
        auraDone ? "" : AURA_HELP,
      ),
    );
    if (endField) {
      const source = EASED_SOURCES[easedSource(ctx.entry)] || "";
      items.push(
        step(
          "end",
          n++,
          `Headache eased <span class="hint">(optional)</span>`,
          endDone,
          endDone ? [`At ${fmtTime(hass, ended)}`, source].filter(Boolean).join(" · ") : "Not yet",
          (isCurrent) =>
            endDone
              ? `<button class="small" data-action="step-edit" data-step="end" ${busy}>Change</button>`
              : `<button class="${isCurrent ? "primary" : ""}" data-action="eased-now" ${busy}>Now</button>
    <button class="small" data-action="step-edit" data-step="end" ${busy}>Earlier…</button>
    ${this._has("conclude") ? `<button class="small" data-action="eased-slept" ${busy}>Slept it off</button>` : ""}`,
          endDone ? "" : EASED_HELP,
        ),
      );
    }
    // conclude acts on the person's newest log that isn't concluded, so
    // an older one (picked in History) is left to Headache eased.
    const canConclude = !ctx.finish || (this._has("conclude") && this._isCurrent(ctx.id));
    items.push(
      step(
        "save",
        n,
        "Conclude migraine log",
        false,
        canConclude
          ? "Ends the log, whether or not the headache has eased. Done for now keeps it in progress: every change is already kept."
          : "Every change is already kept. Done for now goes back; the log stays in progress until the headache has eased.",
        (isCurrent) => {
          const later = ctx.finish ? "finish-done" : "save-later";
          // When Conclude is the highlighted step, Done for now is an
          // ordinary button so Conclude stands out; otherwise it has the
          // green outline. Same size either way.
          const laterClass = isCurrent && canConclude ? "" : "later";
          return `${canConclude ? `<button class="${isCurrent ? "primary" : ""}" data-action="conclude" ${busy}>Conclude migraine log</button>` : ""}
    <button class="${laterClass}" data-action="${later}" ${busy}>Done for now</button>
    ${ctx.finish ? "" : `<button class="danger" data-action="ask-discard" ${busy}>Discard</button>`}`;
        },
      ),
    );
    return `<h3 id="steps-h">Next steps</h3><ol class="steps" id="steps" aria-labelledby="steps-h">${items.join("")}</ol>`;
  }

  /* --- History -------------------------------------------------------- */

  async _loadHistory() {
    if (this._history.loading) {
      // Fetch again once the current fetch ends, so a change isn't missed.
      this._history.again = true;
      return this._history.loading;
    }
    this._history.loading = this._fetchHistory();
    return this._history.loading;
  }

  async _fetchHistory() {
    const h = this._history;
    h.stale = false;
    try {
      const data = { people: [this._entityId] };
      if (this._api === true) {
        data.status = "saved";
        data.limit = PICKER_COUNT;
      }
      const response = await this._call("list_entries", data, { response: true, target: false });
      const entries = (response?.entries || []).filter((e) => e.status === "saved").reverse();
      h.entries = entries.slice(0, PICKER_COUNT);
      h.loaded = true;
      const stillThere = h.entries.some((e) => e.entry_id === h.picked);
      if (!h.userPicked || !stillThere) {
        h.picked = h.entries[0]?.entry_id || null;
        h.userPicked = false;
        h.draft = { fields: {} };
        this._clearTyping("h-");
      }
      await this._loadPicked();
    } catch (err) {
      this._say(errorText(err), true, null);
    } finally {
      h.loading = null;
      if (h.again) {
        h.again = false;
        await this._loadHistory();
      }
      this._render();
    }
  }

  async _loadPicked() {
    const id = this._history.picked;
    const full = id ? await this._fetchEntry(id) : null;
    this._noteEnd(full);
    if (id === this._history.picked) this._history.full = full;
  }

  _clearTyping(prefix) {
    for (const key of Object.keys(this._typing)) if (key.startsWith(prefix)) delete this._typing[key];
  }

  _pickedSummary() {
    return this._history.entries.find((e) => e.entry_id === this._history.picked) || null;
  }

  /** History's values: the stored entry with the draft on top. */
  _historyValues() {
    const h = this._history;
    const full = h.full || {};
    const fields = { ...(full.fields || {}) };
    for (const [key, value] of Object.entries(h.draft.fields)) fields[key] = value;
    return {
      onset: h.draft.onset !== undefined ? h.draft.onset : full.onset || this._pickedSummary()?.onset,
      aura_end: h.draft.aura_end !== undefined ? h.draft.aura_end : full.aura_end,
      medications: h.draft.medications !== undefined ? h.draft.medications : full.medications || [],
      fields,
    };
  }

  _isDirty() {
    const d = this._history.draft;
    return (
      Object.keys(d.fields).length > 0 ||
      d.onset !== undefined ||
      d.aura_end !== undefined ||
      d.medications !== undefined
    );
  }

  _renderMedRows(values) {
    const tz = timeZoneOf(this._hass);
    const now = new Date();
    const rows = values.medications
      .map(
        (m, i) => `<div class="med-row" role="group" aria-label="Medication ${i + 1}">
  <label for="hm-name-${i}">Medication
    <input id="hm-name-${i}" type="text" list="hm-list" maxlength="100" autocomplete="off" value="${esc(this._typing[`hm-name-${i}`] ?? m.name)}" data-med="name" data-index="${i}">
  </label>
  <label for="hm-time-${i}">Taken at
    <input id="hm-time-${i}" type="datetime-local" value="${esc(toInput(parseTime(m.time), tz))}" max="${esc(toInput(now, tz))}" data-med="time" data-index="${i}">
  </label>
  <button class="small danger" data-action="med-remove" data-index="${i}" ${this._disabled()}>Remove</button>
</div>`,
      )
      .join("");
    const list = `<datalist id="hm-list">${this._medications.map((m) => `<option value="${esc(m)}"></option>`).join("")}</datalist>`;
    return `<fieldset><legend>Medications</legend>
  <span class="hint">Up to 24 hours before the onset.</span>
  ${rows || `<p class="muted">None recorded.</p>`}
  ${list}
  <button data-action="med-add" ${this._disabled()}>Add a medication</button>
</fieldset>`;
  }

  _renderHistory() {
    const hass = this._hass;
    const tz = timeZoneOf(hass);
    const h = this._history;
    const now = new Date();
    const name = esc(this._entities.name);

    const back = `<div class="nav"><button class="quiet" data-action="back" aria-label="Back to ${name}'s main screen">← Back</button><h2 tabindex="-1">${name}: history</h2></div>`;
    if (!h.loaded) return `${back}<p role="status">Loading…</p>`;

    // Edit a past attack
    let edit;
    if (!h.entries.length) {
      edit = `<p>No saved attacks yet.</p>`;
    } else {
      const picked = this._pickedSummary();
      const full = h.full;
      const values = this._historyValues();
      const options = h.entries
        .map((e) => {
          const mark = this._notFinished(e) ? "In progress · " : "";
          const label = `${mark}${fmtDayTime(hass, parseTime(e.onset))} · ${localizeSummary(hass, e.summary, e.onset)}`;
          return `<option value="${esc(e.entry_id)}" ${e.entry_id === h.picked ? "selected" : ""}>${esc(label)}</option>`;
        })
        .join("");
      const onset = parseTime(values.onset);
      const aura = parseTime(values.aura_end);
      const severity = this._field("headache_severity");
      const notes = this._field("notes");
      const endTime = this._field("end_time");
      const dirty = this._isDirty();
      let details;
      if (this._api !== true) {
        details = `<p class="hint">Editing every detail of a past attack needs Migraine Barometer 0.1.0 or later.</p>`;
      } else if (!full) {
        details = `<p role="status">Loading the attack…</p>`;
      } else {
        details = `
  <label for="h-onset">Onset
    <input id="h-onset" type="datetime-local" data-hist="onset" value="${esc(toInput(onset, tz))}" max="${esc(toInput(now, tz))}">
  </label>
  <label for="h-aura">Aura ended
    <span class="with-clear"><input id="h-aura" type="datetime-local" data-hist="aura_end" value="${esc(toInput(aura, tz))}" max="${esc(toInput(now, tz))}">
    ${aura ? `<button class="small quiet" data-action="clear-aura" aria-label="Clear aura ended" ${this._disabled()}>Clear</button>` : ""}</span>
  </label>
  ${endTime ? this._fieldHtml("h", endTime, values.fields.end_time) : ""}
  ${severity ? this._fieldHtml("h", severity, values.fields.headache_severity) : ""}
  ${this._renderMedRows(values)}
  ${notes ? this._fieldHtml("h", notes, values.fields.notes) : ""}
  ${this._groupedFields("h", values.fields, QUICK_FIELDS, "h")}
  <div class="row">
    <button class="primary" data-action="save-changes" ${dirty && !this._busy ? "" : "disabled"}>Save changes</button>
    ${dirty ? `<button class="quiet" data-action="undo-changes" ${this._disabled()}>Undo changes</button>` : ""}
  </div>
  <button class="danger" data-action="ask-delete" ${this._disabled()}>Delete this attack…</button>`;
      }
      edit = `
  <label for="pick">Pick an attack
    <span class="hint">Newest first.</span>
    <select id="pick" data-field="pick" ${this._disabled()}>${options}</select>
  </label>
  ${
    picked
      ? `<div class="status"><p><strong>${esc(fmtDayTime(hass, parseTime(picked.onset)))}</strong></p>
    <p class="muted">${esc(full ? entrySummary(hass, full) : localizeSummary(hass, picked.summary, picked.onset))}</p>
    <p class="muted">Conditions ${esc(picked.conditions)}</p>
    ${this._renderCheckIns(full)}
    ${
      full && !this._isConcluded(full) && this._field("end_time")
        ? `<p><span class="badge">In progress</span> ${esc(this._openLogText())}</p>
    <button class="primary" data-action="finish" data-entry="${esc(picked.entry_id)}" ${this._disabled()}>Continue this log: Next steps</button>`
        : ""
    }</div>`
      : ""
  }
  ${details}`;
    }

    // Add a past attack
    const add = `
  <label for="past-onset">Onset of the past attack
    <input id="past-onset" data-field="past-onset" type="datetime-local" value="${esc(h.pastOnset)}" max="${esc(toInput(now, tz))}">
  </label>
  <p class="hint">Conditions are recorded only if the onset is within the last hour. You can add the details above once it's added.</p>
  <button data-action="add-past" ${h.pastOnset && !this._busy ? "" : "disabled"}>Add past attack</button>`;

    // Overview
    const last = parseTime(this._state("last_attack")?.state);
    const count = this._state("attacks_last_30_days")?.state;
    const recent = h.entries
      .slice(0, RECENT_COUNT)
      .map(
        (e) =>
          `<li>${this._notFinished(e) ? `<span class="badge">In progress</span> ` : ""}${esc(fmtDayTime(hass, parseTime(e.onset)))} · ${esc(localizeSummary(hass, e.summary, e.onset))}</li>`,
      )
      .join("");
    const exp = this._exportInfo(now);
    const expires = parseTime(exp?.link_expires);
    let exportBlock;
    if (exp?.url && expires && expires > now) {
      exportBlock = `<a class="button ready" href="${esc(exp.url)}" target="_blank" rel="noopener">Download your file (works until ${esc(fmtTime(hass, expires))})</a>
  <p class="hint">${esc(exp.rows)} ${exp.rows === 1 ? "entry" : "entries"}. The link works only for you, for 5 minutes.</p>`;
    } else {
      exportBlock = `<button data-action="export" ${this._disabled()}>Export to CSV</button>
  ${exp ? `<p class="hint">${exp.url ? "Link expired — press Export to CSV again." : `Saved ${esc(exp.rows)} entries to ${esc(exp.file)} in the media folder.`}</p>` : ""}`;
    }

    return `${back}
<section aria-labelledby="edit-h"><h3 id="edit-h">Edit a past attack</h3>${edit}</section>
<section aria-labelledby="add-h"><h3 id="add-h">Add a past attack</h3>${add}</section>
<section aria-labelledby="ov-h">
  <h3 id="ov-h">Overview</h3>
  <p>Last attack: <strong>${last ? esc(fmtDayTime(hass, last)) : "none yet"}</strong></p>
  <p>Attacks in the last 30 days: <strong>${count != null && count !== "unknown" && count !== "unavailable" ? esc(count) : "0"}</strong></p>
  ${recent ? `<h3>Recent attacks</h3><ul class="recent">${recent}</ul>` : ""}
  <div class="stack" id="export">${exportBlock}</div>
</section>`;
  }

  /**
   * The latest export: the one pressed here, or the person's Last export
   * sensor, whose live link (an attribute the recorder never stores)
   * survives a page reload while it works. A working link wins.
   */
  _exportInfo(now) {
    const works = (e) => Boolean(e?.url && parseTime(e.link_expires) > now);
    const pressed = this._history.export;
    const attrs = this._state("last_export")?.attributes;
    const sensor = attrs?.url ? { url: attrs.url, link_expires: attrs.link_expires, rows: attrs.rows, file: attrs.file } : null;
    const exp = works(pressed) ? pressed : works(sensor) ? sensor : pressed;
    if (works(exp)) this._renderAt(parseTime(exp.link_expires));
    return exp;
  }

  /** Render once more at a time (a link's expiry), once per time. */
  _renderAt(when) {
    const ms = when - new Date() + 1000;
    if (this._renderTimerFor === when.getTime()) return;
    this._renderTimerFor = when.getTime();
    window.setTimeout(() => {
      this._renderTimerFor = null;
      this._render();
    }, Math.max(ms, 1000));
  }

  /* --- Confirmation dialog ------------------------------------------- */

  _renderDialog() {
    if (!this._dialog) return "";
    const { title, text, confirm, cancel = "Keep it", alt = null, confirmClass = "danger" } = this._dialog;
    return `<dialog aria-labelledby="dlg-h" aria-describedby="dlg-t">
  <h2 id="dlg-h">${esc(title)}</h2>
  <p id="dlg-t">${esc(text)}</p>
  <div class="row">
    <button data-action="dialog-cancel" autofocus>${esc(cancel)}</button>
    ${alt ? `<button data-action="dialog-alt">${esc(alt.label)}</button>` : ""}
    <button class="${esc(confirmClass)}" data-action="dialog-confirm">${esc(confirm)}</button>
  </div>
</dialog>`;
  }

  /** Keep it (or Escape): close the dialog, then its onCancel, if any. */
  _cancelDialog() {
    const onCancel = this._dialog?.onCancel;
    this._dialog = null;
    onCancel?.();
    this._render();
  }

  /** If History's draft can't be saved as it is, say why, by Save changes. */
  _recheckDraft() {
    if (!this._isDirty()) return;
    const { error, field } = buildEditRequest(this._history.picked, this._history.draft);
    if (error) this._say(error, true, '[data-action="save-changes"]', field);
  }

  /** Leave History; with unsaved changes, ask first. */
  _leaveHistory(then = null) {
    const go = () => {
      this._history.draft = { fields: {} };
      this._clearTyping("h");
      if (then) {
        then();
        return;
      }
      this._view = "main";
      this._signature = "";
      this._update();
    };
    if (!this._isDirty()) {
      go();
      return;
    }
    this._ask({
      title: "Leave without saving?",
      text: "You have changes to this attack that aren't saved yet. You can keep editing, or leave and discard them.",
      cancel: "Keep editing",
      confirm: "Discard changes",
      run: go,
      onCancel: () => this._recheckDraft(),
    });
  }

  /**
   * Start a new attack while the last one has no end time: one question,
   * with the old one's start time, then start.
   */
  _askStartNew() {
    const old = this._unfinishedNow;
    if (!old) {
      this._run(() => this._call("start"));
      return;
    }
    const when = this._startedText(parseTime(old.onset)).replace(/^Started /, "");
    const start = () => this._call("start");
    if (this._has("conclude")) {
      this._ask({
        title: "Conclude the earlier log first?",
        text: `The migraine log that started ${when} is still in progress.`,
        cancel: "Cancel",
        alt: { label: "Start anyway", run: () => this._run(start) },
        confirm: "Conclude and start",
        confirmClass: "primary",
        run: () =>
          this._run(async () => {
            await this._call("conclude"); // the newest log that isn't concluded: this one
            await start();
          }),
      });
      return;
    }
    this._ask({
      title: "Start a new attack?",
      text: `The last attack (started ${when}) has no time for when the headache eased. Record that as now, or leave it as it is?`,
      cancel: "Cancel",
      alt: { label: "Leave it, start new", run: () => this._run(start) },
      confirm: "Headache eased now, start new",
      confirmClass: "primary",
      run: () =>
        this._run(async () => {
          await this._call("edit_entry", { entry_id: old.entry_id, end_time: new Date().toISOString() });
          await start();
        }),
    });
  }

  _ask(dialog) {
    this._dialog = dialog;
    this._render();
  }

  /* --- Reading inputs ------------------------------------------------- */

  /** A field's value from its input, as the actions want it (null: empty). */
  _readField(target) {
    const { scope, key, kind } = target.dataset;
    const tz = timeZoneOf(this._hass);
    switch (kind) {
      case "boolean":
        return target.value === "" ? null : target.value === "true";
      case "select":
        return target.value === "" ? null : target.value;
      case "multiselect": {
        const boxes = this.shadowRoot.querySelectorAll(`input[name="${scope}-${key}"]`);
        const picked = [...boxes].filter((b) => b.checked).map((b) => b.value);
        return picked.length ? picked : null;
      }
      case "number":
        return target.value === "" ? null : Number(target.value);
      case "time":
        return target.value ? fromInput(target.value, tz)?.toISOString() || null : null;
      default:
        return target.value === "" ? null : target.value;
    }
  }

  /** Save one field of the open attack, or put it in History's draft. */
  _setField(scope, key, value) {
    if (scope === "o") {
      const current = this._openEntry?.fields?.[key];
      if (sameValue(isEmpty(current) ? null : current, value)) return;
      const entryId = this._lastOpenId;
      // Show the choice straight away; the entry is fetched again after.
      if (this._openEntry?.fields) {
        if (value === null) delete this._openEntry.fields[key];
        else this._openEntry.fields[key] = value;
      }
      this._run(async () => {
        if (value === null) await this._call("edit_entry", { entry_id: entryId, clear: [key] });
        else await this._call("update", { [key]: value });
        delete this._typing[`o-${key}`];
      }, key === "notes" ? "Notes saved." : null);
      return;
    }
    if (scope === "f") {
      const entry = this._finish?.entry;
      const current = entry?.fields?.[key];
      if (!entry || sameValue(isEmpty(current) ? null : current, value)) return;
      if (value === null) delete entry.fields[key];
      else entry.fields[key] = value;
      this._run(async () => {
        await this._editFinish(value === null ? { clear: [key] } : { [key]: value });
        delete this._typing[`f-${key}`];
      }, key === "notes" ? "Notes saved." : null);
      return;
    }
    const stored = this._history.full?.fields?.[key];
    if (sameValue(isEmpty(stored) ? null : stored, value)) delete this._history.draft.fields[key];
    else this._history.draft.fields[key] = value;
  }

  /** Save changes and Undo changes follow the draft together, without a redraw. */
  _enableSaveChanges() {
    const btn = this.shadowRoot.querySelector('[data-action="save-changes"]');
    if (!btn) return;
    const dirty = this._isDirty();
    btn.disabled = this._busy || !dirty;
    const undo = btn.parentElement?.querySelector?.('[data-action="undo-changes"]');
    if (dirty && !undo) {
      btn.insertAdjacentHTML("afterend", `<button class="quiet" data-action="undo-changes" ${this._disabled()}>Undo changes</button>`);
    } else if (!dirty && undo) undo.remove();
  }

  /* --- Events --------------------------------------------------------- */

  _onTick() {
    // Not connected to the card API yet (or an older integration): ask again
    // if no retry is already waiting. Subscribe again if that failed.
    if ((this._api === "unknown" || this._api === false) && !this._apiTimer) this._detectApi();
    if (this._api === true && !this._unsub && !this._subFor) this._subscribe();
    // "Connecting…" turns into "Can't find" (or the card) without waiting for Home Assistant.
    if (this._entityMissingSince || this._loadFailSince) this._render();
    // How long ago each dose was, kept current without a redraw.
    const now = new Date();
    for (const span of this.shadowRoot.querySelectorAll?.(".ago[data-time]") || []) {
      const time = parseTime(span.dataset.time);
      if (time) span.textContent = `(${agoText(time, now)})`;
    }
    // "Taken at" follows the clock until the user sets a time.
    const attackScreen = (this._isOpen && this._view === "main") || this._view === "finish";
    if (!attackScreen || !this._med.follow) return;
    const input = this.shadowRoot.getElementById("med-time");
    if (!input || this.shadowRoot.activeElement === input) return;
    const tz = timeZoneOf(this._hass);
    input.value = toInput(now, tz);
    input.max = toInput(now, tz);
  }

  _onToggle(ev) {
    const id = ev.target?.dataset?.section;
    if (!id) return;
    if (ev.target.open) this._openSections.add(id);
    else this._openSections.delete(id);
  }

  _onInput(ev) {
    const t = ev.target;
    const tz = timeZoneOf(this._hass);
    this._noteControl(t);
    if (t.dataset?.key && t.type === "range") {
      const out = t.parentElement.querySelector("output");
      if (out) out.textContent = `${t.value}/${t.max}`;
      t.setAttribute("aria-valuetext", `${t.value} out of ${t.max}`);
      return;
    }
    if (t.dataset?.key && (t.tagName === "TEXTAREA" || t.type === "number")) {
      this._typing[t.id] = t.value;
      if (t.dataset.scope === "h") {
        this._setField("h", t.dataset.key, this._readField(t));
        this._enableSaveChanges();
      }
      return;
    }
    if (t.dataset?.med === "name") {
      this._typing[t.id] = t.value;
      this._editMed(Number(t.dataset.index), { name: t.value });
      return;
    }
    switch (t.dataset?.field) {
      case "med-other": {
        this._med.other = t.value;
        const btn = this.shadowRoot.querySelector('[data-action="medication"]');
        if (btn) btn.disabled = !this._med.other.trim() || this._busy;
        break;
      }
      case "step-time":
        this._stepValue = t.value;
        break;
      case "ci-note":
        this._checkIn.note = t.value;
        break;
      case "past-onset": {
        this._history.pastOnset = t.value;
        const btn = this.shadowRoot.querySelector('[data-action="add-past"]');
        if (btn) btn.disabled = !t.value || this._busy;
        break;
      }
      case "med-time":
        if (t.value) {
          this._med.follow = false;
          this._med.time = fromInput(t.value, tz);
          const hint = this.shadowRoot.getElementById("med-time-hint");
          if (hint) hint.textContent = "As set";
        }
        break;
      default:
        break;
    }
  }

  _onChange(ev) {
    const t = ev.target;
    const tz = timeZoneOf(this._hass);
    this._noteControl(t);
    if (t.dataset?.key) {
      const value = this._readField(t);
      this._setField(t.dataset.scope, t.dataset.key, value);
      if (t.dataset.scope === "h") {
        // Re-render for choices (they change the group's count); not for
        // boxes being typed in.
        if (t.tagName === "TEXTAREA" || t.type === "number") this._enableSaveChanges();
        else this._render();
      }
      return;
    }
    if (t.dataset?.hist) {
      const key = t.dataset.hist;
      const value = t.value ? fromInput(t.value, tz)?.toISOString() : null;
      const stored = this._history.full?.[key] || null;
      const same = value && stored ? parseTime(value).getTime() === parseTime(stored).getTime() : value === stored;
      if (same) delete this._history.draft[key];
      else if (key === "onset" && !value) delete this._history.draft.onset; // the onset can't be empty
      else this._history.draft[key] = value;
      this._enableSaveChanges();
      return;
    }
    if (t.dataset?.med === "time") {
      this._editMed(Number(t.dataset.index), { time: t.value ? fromInput(t.value, tz)?.toISOString() : null });
      return;
    }
    switch (t.dataset?.field) {
      case "ci-pain":
      case "ci-function":
      case "ci-back":
        this._checkIn[t.dataset.field.slice(3)] = t.value;
        this._render();
        break;
      case "med-remember":
        this._med.remember = t.checked;
        break;
      case "step-time":
        this._stepValue = t.value;
        break;
      case "med-choice":
        this._med.choice = t.value;
        this._render();
        if (t.value === OTHER) this.shadowRoot.getElementById("med-other")?.focus();
        break;
      case "med-time": {
        if (t.value) {
          this._med.follow = false;
          this._med.time = fromInput(t.value, tz);
        } else {
          this._med.follow = true;
          this._med.time = null;
        }
        // No re-render: it would move the caret while a time is typed.
        const hint = this.shadowRoot.getElementById("med-time-hint");
        if (hint) hint.textContent = this._med.follow ? FOLLOW_HINT : "As set";
        break;
      }
      case "pick":
        this._history.picked = t.value;
        this._history.userPicked = true;
        this._history.draft = { fields: {} };
        this._history.full = null;
        this._clearTyping("h");
        this._loadPicked().then(() => this._render());
        this._render();
        break;
      default:
        break;
    }
  }

  /** A field changed: its message goes there, and an old one is done. */
  _noteControl(t) {
    this._anchor = focusSelector(t) || this._anchor;
    this._dropMessage();
  }

  /** Change one medication row in History's draft. */
  _editMed(index, patch) {
    const values = this._historyValues();
    const meds = values.medications.map((m) => ({ ...m }));
    if (!meds[index]) return;
    Object.assign(meds[index], patch);
    this._history.draft.medications = meds;
    this._enableSaveChanges();
  }

  _onClick(ev) {
    const target = ev.target.closest?.("[data-action]");
    if (!target || target.disabled) return;
    if (this._busy || target.getAttribute("aria-disabled") === "true") return;
    const action = target.dataset.action;
    if (!action.startsWith("dialog-")) {
      // A new tap: the last message (an error from before, say) is done.
      this._dropMessage();
      this._anchor = focusSelector(target);
      if (action === "export") this._anchor = "#export";
      // A step's buttons change once it's done (Headache eased Now becomes
      // Change), so its message goes under the whole Next steps list.
      if (action.startsWith("step-") || STEP_ACTIONS.has(action)) this._anchor = "#steps";
    }
    switch (action) {
      case "start":
        if (!this._apiKnown || this._waitingForCurrent) break; // a saved log may exist
        this._run(() => this._call("start"));
        break;
      case "history":
        this._view = "history";
        this._signature = "";
        this._update();
        this._recheckDraft();
        if (this._message) this._render();
        break;
      case "back":
        this._leaveHistory();
        break;
      case "save":
      case "save-later":
        // Done for now on the open attack: it's saved, and stays in progress.
        this._run(() => this._call("save"), this._has("conclude") || !this._ctx().ended ? CONTINUE_LATER : "Migraine log concluded.");
        break;
      case "conclude":
        this._conclude();
        break;
      case "ask-discard":
        this._ask({
          title: "Discard this attack?",
          text: "It will be deleted, with its medications and notes. This can't be undone.",
          confirm: "Discard",
          run: () => this._run(() => this._call("discard"), "Attack discarded."),
        });
        break;
      case "medication":
        this._logMedication();
        break;
      case "aura-ended": {
        const now = new Date().toISOString();
        this._run(
          () => (this._view === "finish" ? this._editFinish({ aura_end: now }) : this._call("aura_ended")),
          "Aura end recorded.",
        );
        break;
      }
      case "eased-now":
        this._run(() => this._setEased(new Date(), "now"), "Recorded: headache eased.");
        break;
      case "eased-slept":
        this._run(() => this._setEased(new Date(), "slept_off"), "Recorded: slept it off.");
        break;
      case "no-aura":
        this._run(
          () => (this._view === "finish" ? this._editFinish({ aura_side: "none" }) : this._call("update", { aura_side: "none" })),
          "No aura recorded.",
        );
        break;
      case "no-aura-undo":
        this._run(
          () => this._call("edit_entry", { entry_id: this._ctx().id, clear: ["aura_side"] }),
          "Aura step reopened.",
        );
        break;
      case "finish": {
        const id = target.dataset.entry;
        if (!id) break;
        const known = [this._unfinished, this._history.full].find((e) => e?.entry_id === id) || null;
        if (this._view === "history") this._leaveHistory(() => this._openFinish(id, known));
        else this._openFinish(id, known);
        break;
      }
      case "check-in-send":
        this._sendCheckIn();
        break;
      case "check-in-conclude":
        this._sendCheckInAndConclude();
        break;
      case "check-in-manual":
        this._checkInManual = true;
        this._render();
        this.shadowRoot.getElementById("ci-h")?.scrollIntoView?.({ block: "start" });
        break;
      case "check-in-cancel":
        this._checkInManual = false;
        this._checkIn = emptyCheckIn();
        this._render();
        break;
      case "finish-done":
        this._closeFinish();
        this._say(CONTINUE_LATER, false, null);
        this._render();
        break;
      case "ask-start-new":
        this._askStartNew();
        break;
      case "step-edit": {
        const which = target.dataset.step;
        const tz = timeZoneOf(this._hass);
        const ctx = this._ctx();
        const stored = which === "aura" ? parseTime(ctx.entry?.aura_end) : ctx.ended;
        this._stepEdit = which;
        this._stepValue = toInput(stored || new Date(), tz);
        this._render();
        this.shadowRoot.getElementById("step-time")?.focus();
        break;
      }
      case "step-cancel":
        this._stepEdit = null;
        this._render();
        break;
      case "step-save":
        this._saveStep(target.dataset.step);
        break;
      case "step-clear": {
        const which = target.dataset.step;
        const key = which === "aura" ? "aura_end" : "end_time";
        this._run(async () => {
          await this._call("edit_entry", { entry_id: this._ctx().id, clear: [key] });
          this._stepEdit = null;
        }, which === "aura" ? "Aura end cleared." : "Headache eased time cleared.");
        break;
      }
      case "clear-field": {
        const { scope, key } = target.dataset;
        this._setField(scope, key, null);
        if (scope === "h") this._render();
        break;
      }
      case "clear-aura":
        if (this._history.full?.aura_end) this._history.draft.aura_end = null;
        else delete this._history.draft.aura_end;
        this._render();
        break;
      case "med-add": {
        const values = this._historyValues();
        const onset = values.onset || new Date().toISOString();
        this._history.draft.medications = [...values.medications.map((m) => ({ ...m })), { name: "", time: onset }];
        this._render();
        this.shadowRoot.getElementById(`hm-name-${values.medications.length}`)?.focus();
        break;
      }
      case "med-remove": {
        const index = Number(target.dataset.index);
        const meds = this._historyValues().medications.filter((_m, i) => i !== index);
        this._history.draft.medications = meds;
        this._clearTyping("hm-");
        this._render();
        break;
      }
      case "undo-changes":
        this._history.draft = { fields: {} };
        this._clearTyping("h");
        this._render();
        break;
      case "save-changes":
        this._saveChanges();
        break;
      case "ask-delete": {
        const picked = this._pickedSummary();
        if (!picked) return;
        const when = fmtDayTime(this._hass, parseTime(picked.onset));
        this._ask({
          title: "Delete this attack?",
          text: `The attack on ${when} (${localizeSummary(this._hass, picked.summary, picked.onset)}) will be deleted for good. This can't be undone.`,
          confirm: "Delete",
          run: () =>
            this._run(async () => {
              await this._call("delete_entry", { entry_id: picked.entry_id });
              this._history.userPicked = false;
              this._history.draft = { fields: {} };
              await this._loadHistory();
            }, `Deleted the attack on ${when}.`),
        });
        break;
      }
      case "add-past":
        this._addPast();
        break;
      case "export":
        this._run(async () => {
          const response = await this._call(
            "export_csv",
            { people: [this._entityId] },
            { response: true, target: false },
          );
          this._history.export = response || null;
        }, "Your file is ready. Tap Download.");
        break;
      case "dialog-cancel":
        this._cancelDialog();
        break;
      case "dialog-alt": {
        const run = this._dialog?.alt?.run;
        this._dialog = null;
        this._render();
        run?.();
        break;
      }
      case "dialog-confirm": {
        const run = this._dialog?.run;
        this._dialog = null;
        this._render();
        run?.();
        break;
      }
      default:
        break;
    }
  }

  _saveStep(which) {
    const when = fromInput(this._stepValue, timeZoneOf(this._hass));
    if (!when) {
      this._say("Pick a date and time first.", true, this._anchor, "step-time");
      this._render();
      return;
    }
    this._run(
      async () => {
        const time = when.toISOString();
        if (which === "end") await this._setEased(when, "earlier");
        else if (this._view === "finish") await this._editFinish({ aura_end: time });
        else await this._call("aura_ended", { time });
        this._stepEdit = null;
      },
      which === "aura" ? "Aura end recorded." : "Recorded: headache eased.",
    );
  }

  _logMedication() {
    const meds = this._medications;
    const choice = this._med.choice || (meds.length ? "" : OTHER);
    const name = choice === OTHER ? this._med.other.trim() : choice;
    if (!name) return;
    const data = { name };
    if (!this._med.follow && this._med.time) data.time = this._med.time.toISOString();
    const known = meds.some((m) => m.toLowerCase() === name.toLowerCase());
    const comma = name.includes(",");
    const remember = choice === OTHER && this._med.remember && this._canRemember && !known && !comma;
    const finishing = this._view === "finish" ? this._finish?.entry : null;
    this._run(async () => {
      if (finishing && this._has("add_dose") && this._isCurrent(this._finish.id)) {
        // The current log (0.0.30): add one dose, so two devices can't overwrite each other.
        await this._call("add_dose", data);
      } else if (finishing) {
        // Before 0.0.30: its whole medication list, with this dose added.
        const list = (finishing.medications || []).map((m) => ({ name: m.name, time: m.time }));
        list.push({ name, time: data.time || new Date().toISOString() });
        await this._editFinish({ medications: list });
      } else await this._call("medication", data);
      this._med = { choice: "", other: "", time: null, follow: true, remember: true };
      if (!remember) return;
      try {
        await this._call("add_medication", { name });
        await this._refreshPerson();
      } catch (err) {
        // The dose is logged either way; say only that the list didn't change.
        throw new Error(`${name} logged, but it wasn't added to the list: ${errorText(err)}`);
      }
    }, remember
      ? `${name} logged and added to the list.`
      : comma && this._med.remember && choice === OTHER
        ? `${name} logged. Names with a comma can't be added to the list.`
        : `${name} logged.`);
  }

  _saveChanges() {
    const h = this._history;
    const { data, error, field } = buildEditRequest(h.picked, h.draft);
    if (error) {
      this._say(error, true, this._anchor, field);
      this._render();
      return;
    }
    this._run(async () => {
      await this._call("edit_entry", data);
      h.draft = { fields: {} };
      this._clearTyping("h");
      h.userPicked = true;
      await this._loadHistory();
    }, "Changes saved.");
  }

  _addPast() {
    const h = this._history;
    const onset = fromInput(h.pastOnset, timeZoneOf(this._hass));
    if (!onset) return;
    this._run(async () => {
      const response = await this._call("add_entry", { onset: onset.toISOString() }, { response: true });
      h.pastOnset = "";
      h.picked = response?.entry_id || null;
      h.userPicked = Boolean(h.picked);
      h.draft = { fields: {} };
      await this._loadHistory();
    }, "Past attack added. It's picked above, so you can add its details.");
  }
}

/* ------------------------------------------------------------------ */
/* Card editor                                                         */
/* ------------------------------------------------------------------ */

class MigraineBarometerCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = {};
    this._hass = null;
    this._key = "";
  }

  setConfig(config) {
    this._config = { ...config };
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  _render() {
    if (!this._hass) return;
    const people = listPeople(this._hass);
    const key = JSON.stringify([people, this._config]);
    if (key === this._key) return;
    this._key = key;
    const current = this._config.person || "";
    const known = people.some((p) => p.entity_id === current);
    const options = [
      `<option value="" ${current ? "" : "selected"}>Pick a person…</option>`,
      ...people.map(
        (p) => `<option value="${esc(p.entity_id)}" ${p.entity_id === current ? "selected" : ""}>${esc(p.name)}</option>`,
      ),
      current && !known ? `<option value="${esc(current)}" selected>${esc(current)} (not found)</option>` : "",
    ].join("");
    this.shadowRoot.innerHTML = `<style>
  :host { display: block; }
  label { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; font-weight: 500; color: var(--primary-text-color); }
  label.inline { flex-direction: row; align-items: center; gap: 12px; }
  select { font: inherit; min-height: 44px; padding: 8px; border-radius: 8px; border: 1px solid var(--divider-color); background: var(--card-background-color); color: var(--primary-text-color); }
  input[type="checkbox"] { width: 22px; height: 22px; }
  .hint { font-weight: 400; color: var(--secondary-text-color); font-size: 14px; }
</style>
<label for="person">Person
  <select id="person">${options}</select>
  ${people.length ? "" : `<span class="hint">No Migraine Barometer people yet. Add one under Settings > Devices &amp; services > Migraine Barometer > Add person.</span>`}
</label>
<label class="inline" for="calm">
  <input id="calm" type="checkbox" ${this._config.calm ? "checked" : ""}>
  <span>Calm colors <span class="hint">(dim navy and amber, inside this card only)</span></span>
</label>`;
    this.shadowRoot.getElementById("person").addEventListener("change", (ev) => {
      this._changed({ person: ev.target.value });
    });
    this.shadowRoot.getElementById("calm").addEventListener("change", (ev) => {
      this._changed({ calm: ev.target.checked });
    });
  }

  _changed(patch) {
    const config = { ...this._config, ...patch };
    if (!config.calm) delete config.calm;
    this._config = config;
    this.dispatchEvent(
      new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }),
    );
  }
}

if (!customElements.get(TAG)) customElements.define(TAG, MigraineBarometerCard);
if (!customElements.get(EDITOR_TAG)) customElements.define(EDITOR_TAG, MigraineBarometerCardEditor);

window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === TAG)) {
  window.customCards.push({
    type: TAG,
    name: "Migraine Barometer Log",
    description: "Log a migraine and look back at past attacks, for one person.",
    preview: false,
    documentationURL: "https://github.com/ZinTheDog/migraine-barometer-cards",
  });
}

// Exported for the unit tests (tests/); Home Assistant ignores exports.
export {
  CARD_VERSION,
  MigraineBarometerCard,
  agoText,
  buildEditRequest,
  checkInKind,
  checkInLine,
  cleanSummary,
  entrySummary,
  esc,
  fmtTime,
  fromInput,
  isEmpty,
  listPeople,
  localizeSummary,
  personEntities,
  toInput,
};
