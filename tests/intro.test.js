"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const T = require("../engine/transcript.js");
const D = require("../engine/director.js");
const { makeCurves } = require("./synth.js");

const ce244 = T.parse(fs.readFileSync(path.join(__dirname, "fixtures", "ce244.txt"), "utf8"), { fps: 30 });
const CORE = ["Martin", "Tanya", "Jessica", "Paul"];

test("introduction: finds the welcome, the host and the people introduced (episode 244)", () => {
  const r = T.introduction(ce244, { showName: "Classical et cetera", names: CORE });
  assert.ok(r, "found an introduction");
  assert.match(r.welcomeText, /welcome to another episode of classical/i);
  assert.equal(r.host.name, "Jessica Abood");
  assert.deepEqual(r.names.map((n) => n.name), ["Jessica", "Paul", "Tanya", "Martin"]);
  assert.ok(r.names[0].host && r.names[0].fullName === "Jessica Abood");
  assert.ok(r.welcomeSec > 540 && r.welcomeSec < 560, "welcome at about 9:11, got " + r.welcomeSec);
  // Solo on the host until the first other name, then the wide past the last one.
  assert.ok(r.wideSec > r.welcomeEndSec - 0.01 && r.wideSec <= r.names[1].sec);
  assert.ok(r.endSec > r.names[3].sec);
});

test("introduction: full names set on speakers win; guests are picked up from cue phrases", () => {
  const segs = [
    { startSec: 0, endSec: 10, text: "Okay are we rolling. Yes." },
    { startSec: 40, endSec: 60, text: "Hello and welcome to Classical et cetera. I'm Paul. With me are Tanya and Martin, and we're joined by Dr. Malcolm Guite. Thanks for having me." },
    { startSec: 60, endSec: 300, text: "So today we're talking about poetry and a great deal more that goes on for a long while." }
  ];
  const r = T.introduction(segs, { showName: "Classical et cetera", names: ["Martin Cothran", "Tanya", "Paul"] });
  assert.equal(r.host.name, "Paul");
  const byName = Object.fromEntries(r.names.map((n) => [n.name, n]));
  assert.equal(byName["Martin Cothran"].fullName, "Martin Cothran");
  const guest = r.names.find((n) => n.guest);
  assert.ok(guest && guest.name === "Dr. Malcolm Guite", JSON.stringify(r.names));
});

test("introduction: no welcome, no introduction", () => {
  assert.equal(T.introduction([{ startSec: 0, endSec: 20, text: "Just some talk about books." }], { names: CORE }), null);
});

test("intro cut: host's solo cam through the welcome, then the wide for the introductions", () => {
  const speakers = [{ id: "A", name: "Host" }, { id: "B", name: "Guest" }];
  const cameras = [{ id: "cW", videoTrack: 0, shows: ["A", "B"] }, { id: "cA", videoTrack: 1, shows: ["A"] }, { id: "cB", videoTrack: 2, shows: ["B"] }];
  // A talks from 2 s to 20 s (welcome and introductions), then B.
  const input = makeCurves([["A", 2, 20], ["B", 20.5, 40]], { durationSec: 42 });
  const at = (r, t) => r.shots.find((s) => s.startSec <= t && s.endSec > t);
  const r = D.plan(input, { speakers, cameras, style: { openOnWideSec: 3, minWideSec: 5 }, intro: { startSec: 2, wideSec: 8, endSec: 12 } });
  assert.equal(at(r, 3).cameraId, "cA", "solo on the host during the welcome (overrides open on wide)");
  assert.equal(at(r, 3).reason, "intro");
  assert.equal(at(r, 9).cameraId, "cW");
  assert.equal(at(r, 9).reason, "intro-wide");
  assert.equal(at(r, 36).cameraId, "cB", "normal cutting after the introductions");
  // Range plans shift the intro into the range's own time.
  const ranged = D.planRange(input, { speakers, cameras, intro: { startSec: 2, wideSec: 8, endSec: 12 } }, 1, 41);
  assert.equal(at(ranged, 3).cameraId, "cA");
  assert.equal(at(ranged, 9).cameraId, "cW");
  // Manual locks still win.
  const locked = D.plan(input, { speakers, cameras, intro: { startSec: 2, wideSec: 8, endSec: 12 }, overrides: [{ startSec: 9, endSec: 11, cameraId: "cB" }] });
  assert.equal(at(locked, 10).cameraId, "cB");
});

test("intro wide holds at least 15 s for the name cards (adjustable)", () => {
  const speakers = [{ id: "A", name: "Host" }, { id: "B", name: "Guest" }];
  const cameras = [{ id: "cW", videoTrack: 0, shows: ["A", "B"] }, { id: "cA", videoTrack: 1, shows: ["A"] }, { id: "cB", videoTrack: 2, shows: ["B"] }];
  const input = makeCurves([["A", 2, 20], ["B", 20.5, 50]], { durationSec: 52 });
  const wideRun = (r) => { const s = r.shots.find((x) => x.reason === "intro-wide"); return [s.startSec, s.endSec]; };
  // Names said quickly (8-12 s): the wide still runs to 8 + 15 = 23 s.
  assert.deepEqual(wideRun(D.plan(input, { speakers, cameras, intro: { startSec: 2, wideSec: 8, endSec: 12 } })), [8, 23]);
  assert.deepEqual(wideRun(D.plan(input, { speakers, cameras, intro: { startSec: 2, wideSec: 8, endSec: 12, holdSec: 6 } })), [8, 14]);
  // A long round of introductions keeps the wide past the hold.
  assert.deepEqual(wideRun(D.plan(input, { speakers, cameras, intro: { startSec: 2, wideSec: 8, endSec: 30 } })), [8, 30]);
});

test("intro on the show's setup: the welcome is always on the dolly, even moving or misread, then the wide holds", () => {
  // The user's show: V1 static wide, V2 operated dolly that follows the speaker. No fixed close-ups.
  const speakers = [{ id: "A", name: "Jessica" }, { id: "B", name: "Paul" }];
  const cameras = [{ id: "W", videoTrack: 0, shows: ["A", "B"] }, { id: "F", videoTrack: 1, shows: [], follows: true, moving: true }];
  const HOP = 1 / 6;
  const motion = (dur, moves) => {
    const v = new Float32Array(Math.ceil(dur / HOP)).fill(0);
    moves.forEach(([a, b, x]) => { for (let i = Math.round(a / HOP); i < Math.round(b / HOP); i++) v[i] = x; });
    return { hopSec: HOP, values: v };
  };
  const mk = (moves, framing) => Object.assign(makeCurves([["A", 2, 30], ["B", 30.5, 60]], { durationSec: 62 }),
    { cameraMotion: { F: motion(62, moves) } }, framing ? { framing } : {});
  const intro = { startSec: 2, wideSec: 9, endSec: 12, hostId: "A" };
  const at = (r, t) => r.shots.find((s) => s.startSec <= t && s.endSec > t);
  const wide = (r) => r.shots.find((s) => s.reason === "intro-wide");

  // Steady and on the host: the solo, no flag.
  const calm = D.plan(mk([]), { speakers, cameras, intro });
  assert.equal(at(calm, 4).cameraId, "F"); assert.equal(at(calm, 4).reason, "intro");
  assert.equal(calm.intro.forced, false);
  assert.deepEqual([wide(calm).startSec, wide(calm).endSec], [9, 24], "wide from the cast introductions, held 15 s");

  // The operator is still finding the host as the welcome starts: the solo anyway, flagged.
  const moving = D.plan(mk([[1.5, 4, 15]]), { speakers, cameras, intro });
  assert.equal(at(moving, 3).cameraId, "F", "solo cam even while it settles");
  assert.equal(moving.intro.forced, true);
  assert.equal(at(moving, 10).cameraId, "W");

  // Framing misread as the guest: still the solo for the welcome.
  const misread = D.plan(mk([], { F: [{ startSec: 0, endSec: 62, speakerId: "B" }] }), { speakers, cameras, intro });
  assert.equal(at(misread, 4).cameraId, "F");
  assert.equal(at(misread, 10).cameraId, "W");
});
