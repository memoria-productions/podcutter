"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const K = require("../engine/keys.js");

// The shape of a Premiere 2025 [Custom].kys (trimmed).
const KYS = `<?xml version="1.0" encoding="UTF-8"?>
<PremiereData Version="3"><shortcuts Version="5">
  <context.program.monitor Version="1">
    <item.57 Version="1"><virtualkey>2147483730</virtualkey><modifier.ctrl>true</modifier.ctrl><modifier.alt>false</modifier.alt><modifier.shift>false</modifier.shift><commandname>cmd.monitor.rulers</commandname></item.57>
  </context.program.monitor>
  <context.global Version="1">
    <item.410 Version="1"><virtualkey>2147483697</virtualkey><modifier.ctrl>true</modifier.ctrl><modifier.alt>false</modifier.alt><modifier.shift>false</modifier.shift><commandname>cmd.multicam.choose.camera.1</commandname></item.410>
    <item.411 Version="1"><commandname>cmd.multicam.choose.camera.10</commandname></item.411>
    <item.418 Version="1"><virtualkey>2147483698</virtualkey><modifier.ctrl>true</modifier.ctrl><modifier.alt>false</modifier.alt><modifier.shift>false</modifier.shift><commandname>cmd.multicam.choose.camera.2</commandname></item.418>
    <item.419 Version="1"><virtualkey>43</virtualkey><modifier.ctrl>false</modifier.ctrl><modifier.alt>true</modifier.alt><modifier.shift>false</modifier.shift><commandname>cmd.multicam.choose.camera.3</commandname></item.419>
    <item.426 Version="1"><virtualkey>2147483697</virtualkey><modifier.ctrl>false</modifier.ctrl><modifier.alt>false</modifier.alt><modifier.shift>false</modifier.shift><commandname>cmd.multicam.choosenocut.camera1</commandname></item.426>
  </context.global>
</shortcuts></PremiereData>`;

test("reads the Cut to Camera shortcuts from a .kys file", () => {
  const s = K.parseShortcuts(KYS);
  assert.deepEqual(s["cmd.multicam.choose.camera.1"][0], { key: "1", code: 0x31, ctrl: true, alt: false, shift: false, context: "global" });
  assert.equal(s["cmd.monitor.rulers"][0].context, "program.monitor");
  const cams = K.cutToCameraKeys(s, 4);
  assert.deepEqual(cams.map((c) => c.label), ["Ctrl+1", "Ctrl+2", "Alt+key #43", null]);
  assert.ok(cams[0].usable && cams[1].usable);
  assert.equal(cams[2].usable, null, "a special key (arrow, F-key) can't be typed by the helper");
  assert.equal(cams[3].usable, null, "camera 4 has no shortcut");
});

test("finds the Edit > Label shortcut for a colour", () => {
  const s = K.parseShortcuts(KYS.replace("</context.global>",
    `<item.127 Version="1"><virtualkey>2147483702</virtualkey><modifier.ctrl>true</modifier.ctrl><modifier.alt>true</modifier.alt><modifier.shift>false</modifier.shift><commandname>cmd.edit.label.6</commandname></item.127>
    <item.128 Version="1"><commandname>cmd.edit.label.7</commandname></item.128>
  </context.global>`));
  assert.equal(K.LABELS[6], "Rose");
  assert.equal(K.labelKey(s, 6).label, "Ctrl+Alt+6");
  assert.equal(K.labelKey(s, 7).usable, null, "Mango has no shortcut");
});

// ---- which set is active, and adding what's missing
const fs = require("fs"), os = require("os"), path = require("path");
const DEFAULTS = `<?xml version="1.0" encoding="UTF-8"?>
<PremiereData Version="3">
\t<shortcuts Version="5">
\t\t<context.global Version="1">
\t\t\t<itemcount>3</itemcount>
\t\t\t<item.0 Version="1">
\t\t\t\t<commandname>cmd.multicam.choose.camera.1</commandname>
\t\t\t\t<modifier.shift>false</modifier.shift>
\t\t\t\t<modifier.alt>false</modifier.alt>
\t\t\t\t<modifier.ctrl>true</modifier.ctrl>
\t\t\t\t<virtualkey>2147483697</virtualkey>
\t\t\t</item.0>
\t\t\t<item.1 Version="1">
\t\t\t\t<commandname>cmd.multicam.choose.camera.2</commandname>
\t\t\t\t<modifier.shift>false</modifier.shift>
\t\t\t\t<modifier.alt>false</modifier.alt>
\t\t\t\t<modifier.ctrl>true</modifier.ctrl>
\t\t\t\t<virtualkey>2147483698</virtualkey>
\t\t\t</item.1>
\t\t\t<item.2 Version="1">
\t\t\t\t<commandname>cmd.edit.label.5</commandname>
\t\t\t</item.2>
\t\t\t<item.3 Version="1">
\t\t\t\t<commandname>cmd.file.something</commandname>
\t\t\t\t<modifier.shift>true</modifier.shift>
\t\t\t\t<modifier.alt>true</modifier.alt>
\t\t\t\t<modifier.ctrl>false</modifier.ctrl>
\t\t\t\t<virtualkey>2147483730</virtualkey>
\t\t\t</item.3>
\t\t</context.global>
\t</shortcuts>
</PremiereData>`;

function fakeMachine(prefsSet, userKys) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pc-keys-"));
  const docs = path.join(root, "Documents"), pf = path.join(root, "Program Files");
  const prof = path.join(docs, "Adobe", "Premiere Pro", "25.0", "Profile-bob");
  fs.mkdirSync(prof, { recursive: true });
  if (prefsSet) fs.writeFileSync(path.join(prof, "Adobe Premiere Pro Prefs"),
    `<PremiereData><FE.Prefs.Shortcuts.Filename>${prefsSet}</FE.Prefs.Shortcuts.Filename><BE.Prefs.LabelDefaults.Sequence>5</BE.Prefs.LabelDefaults.Sequence></PremiereData>`);
  if (userKys) { fs.mkdirSync(path.join(prof, "Win")); fs.writeFileSync(path.join(prof, "Win", userKys.name), userKys.xml); }
  const inst = path.join(pf, "Adobe", "Adobe Premiere Pro 2025", "Keyboard Shortcuts", "en");
  fs.mkdirSync(inst, { recursive: true });
  fs.writeFileSync(path.join(inst, "Adobe Premiere Pro Defaults.kys"), DEFAULTS);
  return { docs, pf, prof };
}

test("a machine that never changed a shortcut: Premiere's defaults, from the install folder", () => {
  const m = fakeMachine("Adobe Premiere Pro Defaults.kys");
  const a = K.activeShortcuts([m.docs], [m.pf], true);
  assert.equal(a.name, "Adobe Premiere Pro Defaults.kys");
  assert.equal(a.file.builtIn, true);
  assert.equal(a.file.path, path.join(m.pf, "Adobe", "Adobe Premiere Pro 2025", "Keyboard Shortcuts", "en", "Adobe Premiere Pro Defaults.kys"));
  assert.deepEqual(K.cutToCameraKeys(K.parseShortcuts(fs.readFileSync(a.file.path, "utf8")), 2).map((c) => c.label), ["Ctrl+1", "Ctrl+2"]);
});

test("the set the prefs name wins over a newer, unused one in the profile", () => {
  const m = fakeMachine("[Custom].kys", { name: "[Custom].kys", xml: KYS });
  fs.writeFileSync(path.join(m.prof, "Win", "Old experiment.kys"), DEFAULTS);
  const a = K.activeShortcuts([m.docs], [m.pf], true);
  assert.equal(a.name, "[Custom].kys");
  assert.equal(a.file.builtIn, false);
  assert.equal(K.labelDefaults(a.prefs).sequence, 5);
  // No prefs at all (Premiere never closed cleanly): the newest set in the profile.
  fs.unlinkSync(path.join(m.prof, "Adobe Premiere Pro Prefs"));
  assert.equal(K.activeShortcuts([m.docs], [m.pf], true).name, "Old experiment.kys");
});

test("missing shortcuts get free keys and are written into the set", () => {
  const s = K.parseShortcuts(DEFAULTS);
  const reqs = K.requirements({ cameras: 2, labels: [6, 5] });
  const checked = K.checkRequirements(s, reqs);
  assert.deepEqual(checked.map((r) => r.ok), [true, true, false, false]);
  const plan = K.planShortcuts(s, checked);
  // Alt+Shift+R belongs to another command here, so Rose gets the next candidate.
  assert.deepEqual(plan.map((p) => p.req.name + "=" + p.label), ["Label > Rose=Ctrl+Alt+Shift+R", "Label > Forest=Alt+Shift+F"]);
  const out = K.addShortcuts(DEFAULTS, plan);
  const after = K.checkRequirements(K.parseShortcuts(out), reqs);
  assert.ok(after.every((r) => r.ok), JSON.stringify(after.map((r) => r.label)));
  // Forest was listed without a key: it gets the key in place. Rose is a new item, and the count goes up.
  assert.equal((out.match(/cmd\.edit\.label\.5/g) || []).length, 1);
  assert.match(out, /<item\.4 Version="1">\n\t\t\t\t<virtualkey>2147483730<\/virtualkey>/);
  assert.match(out, /<itemcount>4<\/itemcount>/);
  assert.equal(K.parseShortcuts(out)["cmd.file.something"][0].label, undefined); // untouched
  assert.equal(out.indexOf(DEFAULTS.slice(0, 120)), 0, "the rest of the file is kept as it was");
});
