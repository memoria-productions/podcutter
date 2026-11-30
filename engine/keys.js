/*
 * PodCutter — multicam by keystrokes (experimental, Windows).
 *
 * Premiere has no scripting call to switch a multicam angle, but its "Cut to Camera N" command does it from the
 * keyboard: with the playhead parked on a multicam clip it cuts there and switches to camera N. This module reads
 * the user's keyboard shortcuts (.kys) to find those keys, and sends them to Premiere through a small PowerShell
 * helper that only types while Premiere is the window in front.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.PodKeys = api;
  else if (root) root.PodKeys = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var req = typeof require === "function" ? require : null;
  var fs = req && req("fs"), path = req && req("path"), cp = req && req("child_process");

  // .kys virtual keys: printable keys are their character with the top bit set (0x80000031 = "1");
  // other values are Premiere's own codes for arrows, function keys and so on.
  var CHAR_FLAG = 0x80000000;

  /** Parse a .kys file: { commandName: [{ key: "1" | null, code, ctrl, alt, shift, context }] } */
  function parseShortcuts(xml) {
    var out = {}, context = "";
    var re = /<context\.([^\s>]+)[^>]*>|<item\.\d+[^>]*>([\s\S]*?)<\/item\.\d+>/g, m;
    while ((m = re.exec(String(xml)))) {
      if (m[1]) { context = m[1]; continue; }
      var body = m[2];
      var cmd = /<commandname>([^<]+)<\/commandname>/.exec(body), vk = /<virtualkey>(\d+)<\/virtualkey>/.exec(body);
      if (!cmd || !vk) continue;
      var v = Number(vk[1]), isChar = v >= CHAR_FLAG;
      var flag = function (name) { return new RegExp("<modifier\\." + name + ">true<").test(body); };
      (out[cmd[1]] = out[cmd[1]] || []).push({
        key: isChar ? String.fromCharCode(v - CHAR_FLAG) : null, code: isChar ? v - CHAR_FLAG : v,
        ctrl: flag("ctrl"), alt: flag("alt"), shift: flag("shift"), context: context
      });
    }
    return out;
  }

  /** "Ctrl+Alt+1" */
  function describe(k) {
    return (k.ctrl ? "Ctrl+" : "") + (k.alt ? "Alt+" : "") + (k.shift ? "Shift+" : "") + (k.key !== null ? k.key.toUpperCase() : "key #" + k.code);
  }

  /** A command's Timeline (or global) keys: { keys: [..], usable, label }; usable = a printable key we can type. */
  function commandKey(shortcuts, cmd) {
    var keys = (shortcuts[cmd] || []).filter(function (k) { return k.context === "global" || k.context === "timeline"; });
    var usable = keys.filter(function (k) { return k.key !== null; })[0] || null;
    return { keys: keys, usable: usable, label: usable ? describe(usable) : keys.length ? describe(keys[0]) : null };
  }

  /** The keys for "Cut to Camera 1..n": [{ camera, keys: [..], usable, label }]. */
  function cutToCameraKeys(shortcuts, n) {
    var res = [];
    for (var i = 1; i <= (n || 4); i++) {
      var k = commandKey(shortcuts, "cmd.multicam.choose.camera." + i);
      k.camera = i; res.push(k);
    }
    return res;
  }

  /** Premiere's label colours in Edit > Label order; index n is the command cmd.edit.label.n. */
  var LABELS = ["Violet", "Iris", "Caribbean", "Lavender", "Cerulean", "Forest", "Rose", "Mango",
                "Purple", "Blue", "Teal", "Magenta", "Tan", "Green", "Brown", "Yellow"];
  function labelKey(shortcuts, index) { return commandKey(shortcuts, "cmd.edit.label." + index); }

  /**
   * Where Windows really keeps Documents. Folder redirection (e.g. to a network share) moves it away from
   * %USERPROFILE%\Documents, and Premiere follows the redirect.
   */
  // Asked once per session: reg.exe is a process launch, and the panel looks up shortcuts on every redraw.
  var redirectedDocs;
  function documentsFolders(extra) {
    var list = [].concat(extra || []);
    if (process.platform === "win32") {
      if (redirectedDocs === undefined) {
        redirectedDocs = null;
        try {
          var out = cp.execSync('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders" /v Personal',
            { encoding: "utf8", windowsHide: true, timeout: 5000 });
          var m = /Personal\s+REG_\w+\s+(.+)/.exec(out);
          if (m) redirectedDocs = m[1].trim();
        } catch (e) { /* fall back to the usual places */ }
      }
      if (redirectedDocs) list.unshift(redirectedDocs);
    }
    if (process.env.USERPROFILE) list.push(path.join(process.env.USERPROFILE, "Documents"));
    return list.filter(function (d, i) { return d && list.indexOf(d) === i; });
  }

  /**
   * Premiere's keyboard shortcut files, newest first, from Adobe\Premiere Pro\<version>\Profile-*\Win in each of
   * the given Documents folders (or, by default, wherever Windows keeps Documents).
   */
  function findShortcutFiles(documentsDirs) {
    var files = [];
    documentsFolders(documentsDirs).forEach(function (d) { files = files.concat(shortcutFilesIn(d)); });
    return files.sort(function (a, b) { return b.mtime - a.mtime; });
  }
  function shortcutFilesIn(documentsDir) {
    var base = path.join(documentsDir, "Adobe", "Premiere Pro"), files = [];
    try {
      fs.readdirSync(base).forEach(function (ver) {
        var vdir = path.join(base, ver);
        try {
          fs.readdirSync(vdir).filter(function (p) { return /^Profile-/.test(p); }).forEach(function (prof) {
            var win = path.join(vdir, prof, "Win");
            try {
              fs.readdirSync(win).filter(function (f) { return /\.kys$/i.test(f); }).forEach(function (f) {
                var full = path.join(win, f);
                files.push({ path: full, version: ver, mtime: fs.statSync(full).mtimeMs });
              });
            } catch (e) { /* no Win folder */ }
          });
        } catch (e) { /* not a folder */ }
      });
    } catch (e) { /* no Premiere settings here */ }
    return files;
  }

  // ---------------------------------------------------------------- which shortcut set is active

  /** A tag's text in Premiere's prefs XML, or null. */
  function prefValue(prefsXml, tag) {
    var m = new RegExp("<" + tag.replace(/\./g, "\\.") + ">([^<]*)</").exec(String(prefsXml || ""));
    return m ? m[1] : null;
  }
  /** The active keyboard shortcut set's file name ("[Custom].kys", "Adobe Premiere Pro Defaults.kys"), or null. */
  function activeSetName(prefsXml) { return prefValue(prefsXml, "FE.Prefs.Shortcuts.Filename"); }
  /** Label colours Premiere gives new items (Preferences > Labels): what un-relabelled pieces go back to. */
  function labelDefaults(prefsXml) {
    var get = function (k, d) { var v = prefValue(prefsXml, "BE.Prefs.LabelDefaults." + k); return v !== null && /^\d+$/.test(v) && +v < 16 ? +v : d; };
    return { sequence: get("Sequence", 5), video: get("Video", 0), av: get("AV", 1) };
  }

  /** Premiere's install folders (C:\Program Files\Adobe\Adobe Premiere Pro 2025 …), newest first. */
  function installFolders(roots) {
    roots = roots || [process.env.ProgramFiles || "C:\\Program Files"];
    var out = [];
    roots.forEach(function (r) {
      var base = path.join(r, "Adobe");
      try {
        fs.readdirSync(base).filter(function (d) { return /^Adobe Premiere Pro/i.test(d); }).forEach(function (d) { out.push(path.join(base, d)); });
      } catch (e) { /* no Adobe folder */ }
    });
    return out.sort().reverse();
  }
  /** A built-in set (Adobe Premiere Pro Defaults.kys …) from an install's Keyboard Shortcuts folder, English first. */
  function builtInSet(installDir, name) {
    var base = path.join(installDir, "Keyboard Shortcuts"), langs;
    try { langs = fs.readdirSync(base); } catch (e) { return null; }
    langs.sort(function (a, b) { return (b === "en") - (a === "en") || a.localeCompare(b); });
    for (var i = 0; i < langs.length; i++) {
      var f = path.join(base, langs[i], name);
      try { return { path: f, mtime: fs.statSync(f).mtimeMs, builtIn: true }; } catch (e) { /* not in this language */ }
    }
    return null;
  }

  /**
   * The shortcut set Premiere is using: { file: { path, version, mtime, builtIn }, name, profileDir, winDir, prefs }.
   * Premiere names it in its prefs (FE.Prefs.Shortcuts.Filename). A set you've edited lives in the profile's Win
   * folder; an untouched one (Adobe Premiere Pro Defaults) only in Premiere's install folder, which is why a
   * machine that never changed a shortcut has no .kys of its own. Newest Premiere version first. exact: look only in
   * documentsDirs (not also wherever Windows keeps Documents); installRoots: where Program Files is (tests).
   */
  function activeShortcuts(documentsDirs, installRoots, exact) {
    var profiles = [];
    (exact ? documentsDirs : documentsFolders(documentsDirs)).forEach(function (d) {
      var base = path.join(d, "Adobe", "Premiere Pro");
      try {
        fs.readdirSync(base).forEach(function (ver) {
          try {
            fs.readdirSync(path.join(base, ver)).filter(function (p) { return /^Profile-/.test(p); }).forEach(function (p) {
              profiles.push({ version: ver, dir: path.join(base, ver, p) });
            });
          } catch (e) { /* not a folder */ }
        });
      } catch (e) { /* no Premiere settings here */ }
    });
    profiles.sort(function (a, b) { return parseFloat(b.version) - parseFloat(a.version); });
    var installs = installFolders(installRoots);
    for (var i = 0; i < profiles.length; i++) {
      var pr = profiles[i], winDir = path.join(pr.dir, "Win"), prefs = null;
      try { prefs = fs.readFileSync(path.join(pr.dir, "Adobe Premiere Pro Prefs"), "utf8"); } catch (e) { /* no prefs yet */ }
      var name = activeSetName(prefs), file = null;
      if (name) {
        try { file = { path: path.join(winDir, name), mtime: fs.statSync(path.join(winDir, name)).mtimeMs, builtIn: false }; }
        catch (e) {
          // Not edited: Premiere's own copy. Prefer the install whose year matches the profile (25.0 = 2025).
          var year = String(2000 + Math.floor(parseFloat(pr.version)));
          var order = installs.filter(function (d) { return d.indexOf(year) >= 0; }).concat(installs);
          for (var j = 0; j < order.length && !file; j++) file = builtInSet(order[j], name);
        }
      }
      if (!file) { // no prefs to go by: the newest set in the profile, else Premiere's defaults
        var own = shortcutFilesIn(path.dirname(path.dirname(path.dirname(path.dirname(pr.dir))))).filter(function (f) { return f.version === pr.version; })
          .sort(function (a, b) { return b.mtime - a.mtime; })[0];
        if (own) { file = own; file.builtIn = false; name = path.basename(own.path); }
        else for (var k = 0; k < installs.length && !file; k++) { file = builtInSet(installs[k], "Adobe Premiere Pro Defaults.kys"); name = "Adobe Premiere Pro Defaults.kys"; }
      }
      if (file) { file.version = pr.version; return { file: file, name: name, profileDir: pr.dir, winDir: winDir, prefs: prefs }; }
    }
    return null;
  }

  // ---------------------------------------------------------------- what PodCutter needs, and adding it

  /**
   * The shortcuts PodCutter presses: Cut to Camera 1..cameras (multicam builds), and Edit > Label for each colour
   * in labels (labelling shots by camera). [{ cmd, name, kind, index }]
   */
  function requirements(opts) {
    var out = [];
    for (var i = 1; i <= (opts.cameras || 0); i++) out.push({ cmd: "cmd.multicam.choose.camera." + i, name: "Cut to Camera " + i, kind: "camera", index: i });
    (opts.labels || []).forEach(function (n) {
      if (n >= 0 && n < 16 && !out.some(function (r) { return r.kind === "label" && r.index === n; }))
        out.push({ cmd: "cmd.edit.label." + n, name: "Label > " + LABELS[n], kind: "label", index: n });
    });
    return out;
  }
  /** Each requirement with its key: [{ ...req, keys, usable, label, ok }]. */
  function checkRequirements(shortcuts, reqs) {
    return reqs.map(function (r) {
      var k = commandKey(shortcuts, r.cmd), o = {};
      Object.keys(r).forEach(function (x) { o[x] = r[x]; });
      o.keys = k.keys; o.usable = k.usable; o.label = k.label; o.ok = !!k.usable;
      return o;
    });
  }

  // Suggested keys: Cut to Camera N = Ctrl+N (Premiere's own default); labels Alt+Shift+<a letter of the colour>.
  var LABEL_LETTERS = "VICLEFRMPBTGNHWY";
  function candidates(req) {
    var list = [];
    if (req.kind === "camera") {
      var d = String(req.index % 10);
      list.push({ key: d, ctrl: true, alt: false, shift: false }, { key: d, ctrl: true, alt: true, shift: false }, { key: d, ctrl: true, alt: false, shift: true });
    } else {
      var l = LABEL_LETTERS.charAt(req.index);
      list.push({ key: l, ctrl: false, alt: true, shift: true }, { key: l, ctrl: true, alt: true, shift: true });
      var spare = "0123456789".split("").concat("ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""));
      spare.forEach(function (c) { list.push({ key: c, ctrl: true, alt: true, shift: true }); });
    }
    return list;
  }
  function sameKey(a, b) { return a.key !== null && b.key !== null && a.key.toUpperCase() === b.key.toUpperCase() && !!a.ctrl === !!b.ctrl && !!a.alt === !!b.alt && !!a.shift === !!b.shift; }
  /** Who already has this key in the global or Timeline context (the ones that fire in the Timeline), or null. */
  function keyOwner(shortcuts, key) {
    var cmds = Object.keys(shortcuts);
    for (var i = 0; i < cmds.length; i++) {
      var hit = shortcuts[cmds[i]].some(function (k) { return (k.context === "global" || k.context === "timeline") && sameKey(k, key); });
      if (hit) return cmds[i];
    }
    return null;
  }
  /**
   * Keys for the requirements that have none: [{ req, key: { key, ctrl, alt, shift }, label }], each free in the
   * global and Timeline contexts (and of each other). A requirement with no free candidate is left out.
   */
  function planShortcuts(shortcuts, checked) {
    var taken = [], out = [];
    checked.filter(function (r) { return !r.ok; }).forEach(function (r) {
      var c = candidates(r).filter(function (k) { return !keyOwner(shortcuts, k) && !taken.some(function (t) { return sameKey(t, k); }); })[0];
      if (!c) return;
      taken.push(c);
      out.push({ req: r, key: c, label: describe(c) });
    });
    return out;
  }

  /**
   * The .kys text with these shortcuts added in the global context. A command that's listed without a key gets
   * the key; otherwise it's a new item (the item count goes up). Everything else is left byte for byte.
   */
  function addShortcuts(xml, adds) {
    xml = String(xml);
    var open = /<context\.global[^>]*>/.exec(xml), close = xml.indexOf("</context.global>");
    if (!open || close < 0) throw new Error("This shortcuts file has no global section.");
    var start = open.index + open[0].length, body = xml.slice(start, close);
    var nl = /\r\n/.test(xml) ? "\r\n" : "\n";
    var indent = (/\n([ \t]*)<item\./.exec(body) || [null, "\t\t\t"])[1];
    var inner = (/<item\.\d+[^>]*>\r?\n([ \t]*)</.exec(body) || [null, indent + "\t"])[1];
    var maxIdx = -1, re = /<item\.(\d+)/g, m;
    while ((m = re.exec(body))) maxIdx = Math.max(maxIdx, +m[1]);
    var added = 0;
    adds.forEach(function (a) {
      var k = a.key, vk = String(CHAR_FLAG + k.key.toUpperCase().charCodeAt(0));
      var keyLines = "<virtualkey>" + vk + "</virtualkey>" + nl + inner + "<modifier.ctrl>" + !!k.ctrl + "</modifier.ctrl>" + nl +
        inner + "<modifier.alt>" + !!k.alt + "</modifier.alt>" + nl + inner + "<modifier.shift>" + !!k.shift + "</modifier.shift>" + nl + inner;
      // A bare entry for the command (listed, no key): give it the key.
      var bare = new RegExp("(<item\\.\\d+[^>]*>\\s*)(<commandname>" + a.req.cmd.replace(/\./g, "\\.") + "</commandname>\\s*</item\\.\\d+>)");
      var hit = bare.exec(body);
      if (hit && !/<virtualkey>/.test(hit[0])) { body = body.replace(bare, function (all, head, tail) { return head + keyLines + tail; }); return; }
      maxIdx++; added++;
      var item = indent + '<item.' + maxIdx + ' Version="1">' + nl + inner + keyLines + "<commandname>" + a.req.cmd + "</commandname>" + nl + indent + "</item." + maxIdx + ">" + nl;
      var cnt = /([ \t]*)<itemcount>(\d+)<\/itemcount>/.exec(body);
      if (cnt) body = body.slice(0, cnt.index) + item + body.slice(cnt.index);
      else body = body.replace(/[ \t]*$/, "") + item + indent.slice(1);
    });
    if (added) body = body.replace(/<itemcount>(\d+)<\/itemcount>/, function (all, n) { return "<itemcount>" + (+n + added) + "</itemcount>"; });
    return xml.slice(0, start) + body + xml.slice(close);
  }

  // The helper: reads commands on stdin, one per line.
  //   FG                        -> the title of the window in front
  //   KEY <charCode> <c> <a> <s> -> types that key with modifiers (1/0), only if Premiere is in front;
  //                                answers OK, NOFOCUS <title>, or BADKEY
  var HELPER = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type @'",
    "using System; using System.Runtime.InteropServices; using System.Text;",
    "public static class PdKeys {",
    "  [DllImport(\"user32.dll\")] static extern IntPtr GetForegroundWindow();",
    "  [DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);",
    "  [DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] static extern short VkKeyScan(char c);",
    "  [DllImport(\"user32.dll\")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);",
    "  public static string Front() { var s = new StringBuilder(512); GetWindowText(GetForegroundWindow(), s, 512); return s.ToString(); }",
    "  static void Tap(byte vk, bool down) { keybd_event(vk, 0, down ? 0u : 2u, UIntPtr.Zero); }",
    "  public static bool Send(char c, bool ctrl, bool alt, bool shift) {",
    "    short r = VkKeyScan(c); if (r == -1) return false;",
    "    byte vk = (byte)(r & 0xff);",
    "    if (ctrl) Tap(0x11, true); if (alt) Tap(0x12, true); if (shift) Tap(0x10, true);",
    "    Tap(vk, true); System.Threading.Thread.Sleep(15); Tap(vk, false);",
    "    if (shift) Tap(0x10, false); if (alt) Tap(0x12, false); if (ctrl) Tap(0x11, false);",
    "    return true;",
    "  }",
    "}",
    "'@",
    "[Console]::Out.WriteLine('READY'); [Console]::Out.Flush()",
    "while ($true) {",
    "  $line = [Console]::In.ReadLine(); if ($line -eq $null -or $line -eq 'QUIT') { break }",
    "  $p = $line.Split(' ')",
    "  if ($p[0] -eq 'FG') { [Console]::Out.WriteLine('FG ' + [PdKeys]::Front()) }",
    "  elseif ($p[0] -eq 'KEY') {",
    "    $t = [PdKeys]::Front()",
    "    if ($t -notlike '*Adobe Premiere Pro*') { [Console]::Out.WriteLine('NOFOCUS ' + $t) }",
    "    elseif ([PdKeys]::Send([char][int]$p[1], $p[2] -eq '1', $p[3] -eq '1', $p[4] -eq '1')) { [Console]::Out.WriteLine('OK') }",
    "    else { [Console]::Out.WriteLine('BADKEY') }",
    "  }",
    "  [Console]::Out.Flush()",
    "}"
  ].join("\r\n");

  /** Start the helper. Resolves { send(key) -> Promise<reply>, front() -> Promise<title>, close() }. */
  function startSender() {
    if (process.platform !== "win32") return Promise.reject(new Error("Sending keystrokes is only available on Windows."));
    var encoded = Buffer.from(HELPER, "utf16le").toString("base64");
    var p = cp.spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    var buf = "", waiting = [], err = "";
    p.stdout.on("data", function (d) {
      buf += d;
      var i;
      while ((i = buf.indexOf("\n")) >= 0) {
        var line = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
        var w = waiting.shift(); if (w) w(line);
      }
    });
    p.stderr.on("data", function (d) { err += d; });
    function ask(cmd) {
      return new Promise(function (resolve, reject) {
        var t = setTimeout(function () { reject(new Error("The keystroke helper stopped answering. " + err.slice(0, 200))); }, 5000);
        waiting.push(function (line) { clearTimeout(t); resolve(line); });
        p.stdin.write(cmd + "\n");
      });
    }
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error("The keystroke helper didn't start. " + err.slice(0, 300))); }, 15000);
      waiting.push(function (line) {
        clearTimeout(t);
        if (line !== "READY") return reject(new Error("Unexpected reply from the keystroke helper: " + line));
        resolve({
          front: function () { return ask("FG").then(function (l) { return l.replace(/^FG /, ""); }); },
          send: function (k) { return ask(["KEY", k.key.charCodeAt(0), k.ctrl ? 1 : 0, k.alt ? 1 : 0, k.shift ? 1 : 0].join(" ")); },
          close: function () { try { p.stdin.write("QUIT\n"); p.stdin.end(); } catch (e) { /* already gone */ } }
        });
      });
      p.on("error", function (e) { clearTimeout(t); reject(e); });
    });
  }

  return { parseShortcuts: parseShortcuts, cutToCameraKeys: cutToCameraKeys, commandKey: commandKey, labelKey: labelKey, LABELS: LABELS, describe: describe,
           findShortcutFiles: findShortcutFiles, documentsFolders: documentsFolders, startSender: startSender,
           activeSetName: activeSetName, labelDefaults: labelDefaults, activeShortcuts: activeShortcuts, installFolders: installFolders,
           requirements: requirements, checkRequirements: checkRequirements, planShortcuts: planShortcuts, addShortcuts: addShortcuts, keyOwner: keyOwner };
});
