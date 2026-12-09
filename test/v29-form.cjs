// Runs the dashboard page's own script in jsdom and reports what the
// Label box suggests for each destination choice, as JSON.
// Usage: node test/v29-form.cjs <dashboard.html>   (JSDOM = path to jsdom)
const fs = require("fs");
const { JSDOM, VirtualConsole } = require(process.env.JSDOM);

const html = fs.readFileSync(process.argv[2], "utf8");
const vc = new VirtualConsole(); // page errors unrelated to the form stay quiet
const dom = new JSDOM(html, {
  url: "http://localhost/dashboard?key=testkey",
  runScripts: "dangerously",
  virtualConsole: vc,
});
const doc = dom.window.document;
const dest = doc.getElementById("dest");
const list = () => [...doc.querySelectorAll("#label-suggest option")].map((o) => o.value);

const out = {
  input_list_attr: doc.getElementById("label").getAttribute("list"),
  label_value: doc.getElementById("label").value,
  initial: list(),
  by_choice: {},
};
for (const opt of [...dest.options]) {
  dest.value = opt.value;
  dest.dispatchEvent(new dom.window.Event("change"));
  out.by_choice[opt.textContent] = list();
}
console.log(JSON.stringify(out));
