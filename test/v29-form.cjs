// Runs the dashboard page's own script in jsdom and reports what the
// Label box suggests for each destination choice, as JSON.
// v30: reads the page-drawn list (#label-list) instead of the v29 datalist.
// Usage: node test/v29-form.cjs <dashboard.html>   (JSDOM = path to jsdom)
const fs = require("fs");
const { JSDOM, VirtualConsole } = require(process.env.JSDOM);

const html = fs.readFileSync(process.argv[2], "utf8");
const dom = new JSDOM(html, {
  url: "http://localhost/dashboard?key=testkey",
  runScripts: "dangerously",
  virtualConsole: new VirtualConsole(), // unrelated page errors stay quiet
});
const doc = dom.window.document;
const dest = doc.getElementById("dest");
const label = doc.getElementById("label");
const yt = doc.getElementById("yt");

// What the open list offers: [] when the list is closed.
const list = () => {
  const ul = doc.getElementById("label-list");
  if (!ul || ul.hidden) return [];
  return [...ul.querySelectorAll('li[role="option"]:not(.hint)')].map((o) => o.textContent);
};
const openFresh = () => { yt.focus(); label.focus(); return list(); };

const out = {
  input_list_attr: label.getAttribute("aria-controls"),
  label_value: label.value,
  initial: openFresh(),
  by_choice: {},
};
for (const opt of [...dest.options]) {
  dest.value = opt.value;
  dest.dispatchEvent(new dom.window.Event("change"));
  out.by_choice[opt.textContent] = openFresh();
}
console.log(JSON.stringify(out));
