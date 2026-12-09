// v30: drives the Label combobox in jsdom through the acceptance
// scenarios and prints one JSON object of observations.
// Usage: node test/v30-form.cjs <dashboard.html>   (JSDOM = path to jsdom)
const fs = require("fs");
const { JSDOM, VirtualConsole } = require(process.env.JSDOM);

const html = fs.readFileSync(process.argv[2], "utf8");
const dom = new JSDOM(html, {
  url: "http://localhost/dashboard?key=testkey",
  runScripts: "dangerously",
  virtualConsole: new VirtualConsole(),
});
const w = dom.window;
const doc = w.document;
const dest = doc.getElementById("dest");
const label = doc.getElementById("label");
const yt = doc.getElementById("yt");
const ul = doc.getElementById("label-list");
const clear = doc.getElementById("label-clear");
const create = doc.getElementById("create");

const choose = (name) => {
  const opt = [...dest.options].find((o) => o.textContent === name);
  dest.value = opt.value;
  dest.dispatchEvent(new w.Event("change"));
};
const shown = () =>
  ul.hidden ? null : [...ul.querySelectorAll("li")].map((li) => li.textContent);
const focusLabel = () => { yt.focus(); label.focus(); };
const type = (text) => {
  label.value = text;
  label.dispatchEvent(new w.Event("input", { bubbles: true }));
};
const key = (k) =>
  label.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const aria = () => ({
  expanded: label.getAttribute("aria-expanded"),
  active: label.getAttribute("aria-activedescendant"),
});

const o = {};

// Roles and the input's own label.
o.roles = {
  input: label.getAttribute("role"),
  list: ul.getAttribute("role"),
  labelFor: doc.querySelector('label[for="label"]') ? true : false,
};

// 1. Project Finder → pick projectpin → switch to OneZine.
choose("Project Finder");
focusLabel();
o.pf_open = shown();
const pp = [...ul.querySelectorAll('li[role="option"]')].find((li) => li.textContent === "projectpin");
pp.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
o.pf_picked = label.value;
o.pf_closed_after_pick = ul.hidden;
choose("OneZine");
o.oz_label_after_switch = label.value;
focusLabel();
o.oz_list_after_switch = shown();

// 2. A label used on both destinations survives the switch.
choose("OneZine");
type("shared");
choose("Project Finder");
o.shared_after_switch = label.value;
focusLabel();
o.shared_list_on_open = shown(); // full list, not filtered by "shared"

// 3. Focusing an empty box shows the full list.
choose("OneZine");
type("");
focusLabel();
o.empty_focus = shown();
o.aria_open = aria();

// 4. Typing filters, arrows move, Enter picks (no submit), Escape closes, × clears.
type("ne");
o.filtered = shown();
type("zzz");
o.no_match = shown();
o.no_match_hint = !!ul.querySelector("li.hint");
type("p");
o.filter_p = shown();
key("ArrowDown");
o.aria_after_down = aria();
o.clear_visible_while_typed = !clear.hidden;
key("Enter");
o.enter_picked = label.value;
o.enter_closed = ul.hidden;
o.enter_did_not_submit = create.textContent === "Create link" && !create.disabled;
focusLabel();
o.escape_open_before = !ul.hidden;
key("Escape");
o.escape_closed = ul.hidden;
o.aria_after_escape = aria();
clear.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
o.after_clear_value = label.value;
o.clear_hidden_after = clear.hidden;
// Clicking outside closes.
focusLabel();
doc.body.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true }));
o.outside_closed = ul.hidden;

// 5. "Other…" shows no list.
choose("Other…");
focusLabel();
o.other_list = shown();

console.log(JSON.stringify(o));
