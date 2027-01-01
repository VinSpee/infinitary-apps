/**
 * Trusted bridge code that keeps words typed on a card whose next version has
 * no field for them (outside request #3711; docs/card-authoring.md, "Words a
 * revision has no field for"), spliced into `FRAME_FORM_SCRIPT`, whose helpers
 * and `form` state it reads.
 *
 * A new document is filled from the draft by name. Typed words left over -
 * their question renamed, removed, turned into another kind of control or
 * never named - are drawn at the end of the body, each in a block with the
 * bridge's own Copy (./frameCopyScript.ts), and ride every later draft
 * reading, so the next version, another window and a restart show them too.
 * They are never part of a reading a button or a reply sends.
 *
 * Only a new document looks for leftovers: another window's change can answer
 * a newer version's question while the earlier body is still on screen.
 */
import { FRAME_KEPT_WORDS_ATTRIBUTE } from "./bridge";

export const FRAME_KEPT_SCRIPT = `  // A field whose words a person reads back: never a slider or a color, whose
  // value no one typed, nor a password, which no card shows.
  function holdsWords(control) {
    return takesWords(control) && control.type !== "password";
  }
  function entryWords(entry) {
    return entry && entry.changed === true && Array.isArray(entry.labels) ? entry.labels.join("") : "";
  }
  function starts(name, prefix) {
    return typeof name === "string" && name.indexOf(prefix) === 0;
  }
  function bare(text) {
    return String(text).replace(/\\s+/g, "");
  }
  // Whether a value, or one anywhere inside it, is just these words: a
  // one-line field drops line breaks, and a setting's number may have gained a
  // unit. \`plain\` text a person sent takes no such number: an unsent 3 is not
  // a sent "3 days".
  function isIn(value, text, plain) {
    if (value && typeof value === "object") return Object.keys(value).some(function (key) { return isIn(value[key], text); });
    if (bare(value) === bare(text)) return true;
    var number = plain || isNaN(text) ? null : /^([+-]?[\\d.]+)([a-z]{1,4}|%)?$/i.exec(String(value).trim());
    return Boolean(number) && Number(number[1]) === Number(text);
  }
  function holdsText(value, text, plain) {
    if (isIn(value, text, plain)) return true;
    try {
      return isIn(JSON.parse(value), text, plain);
    } catch (error) {
      return false;
    }
  }
  // Whether a reply already took these words, from any field or inside a
  // setting: kept ones may have been copied into another field.
  function wasSent(text) {
    return Object.keys(form.carried).some(function (name) {
      var sent = form.carried[name];
      return starts(name, SENT) && Array.isArray(sent.labels) && sent.labels.some(function (words) { return holdsText(words, text, true); });
    });
  }
  function textKey(text) {
    var hash = 2166136261;
    for (var i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(36) + "-" + text.length;
  }
  function keepWords(text) {
    if (text.trim() && !wasSent(text)) form.kept[KEPT + textKey(text)] = text;
  }
  function wordsEntry(name, text) {
    if (!text.trim()) return { name: name, values: [], changed: false };
    var labels = [];
    for (var i = 0; i < text.length; i += ANSWER_TEXT_MAX) labels.push(text.slice(i, i + ANSWER_TEXT_MAX));
    return { name: name, values: [], labels: labels, changed: true };
  }
  function carry(entry) {
    if (entry.name.length <= NAME_MAX) form.carried[entry.name] = entry;
  }
  // A field whose setting is staged under its own name has no answer of its
  // words either.
  function unnamedFields() {
    return Array.prototype.filter.call(document.querySelectorAll("input, textarea"), function (field) {
      return (!field.name || Object.prototype.hasOwnProperty.call(form.staged, field.name)) && !field.hasAttribute("data-inf-write-in-field") && holdsWords(field);
    });
  }
  function noteTyped(field) {
    if (form.filling || form.applying || !field || !field.tagName) return;
    form.typed.add(field);
    questions().forEach(function (group) {
      if (writeInRows(group).some(function (row) { return form.fields.get(row) === field; })) form.wrote[TYPED + "?" + group.name] = true;
    });
  }
  // Whether a hidden field or \`inf.stage\` of the version on screen holds
  // these words: they are that preview's setting then, which a button sends.
  function inSetting(groups, text) {
    return groups.some(function (group) {
      if (!group.staged && !group.controls.every(function (control) { return kindOf(control) === "hidden"; })) return false;
      return (group.staged ? [form.staged[group.name]] : group.controls.map(function (control) { return control.value; })).some(function (value) { return holdsText(value, text); });
    });
  }
  // A preview's own field that shows its setting again is the person's typed
  // one from here on, so a later change to it replaces the words.
  function takesBack(groups, text) {
    return inSetting(groups, text) && unnamedFields().some(function (field) {
      return bare(field.value) === bare(text) && form.typed.add(field);
    });
  }
  // What the questions' own answers leave out of the draft, brought up to date
  // with the page: words in a field with no name, words under a Something else
  // row the answer does not hold whole, and which answers were typed. A
  // preview's words go along even while its setting holds them, since only
  // the next version shows whether that setting is still there.
  function carryWords(groups, answers) {
    unnamedFields().forEach(function (field, place) {
      if (form.typed.has(field)) carry(wordsEntry(TYPED + "#" + place, field.value));
    });
    Object.keys(form.carried).forEach(function (name) {
      if (starts(name, TYPED + "#") && wasSent(entryWords(form.carried[name]))) carry(wordsEntry(name, ""));
    });
    groups.forEach(function (group, index) {
      if (group.staged) return;
      var left = "";
      writeInRows(group).forEach(function (row) {
        var field = form.fields.get(row);
        var text = field ? field.value.trim() : "";
        if (!left && text !== writtenOf(row)) left = text;
      });
      var name = TYPED + "?" + group.name;
      if (left) form.wrote[name] = true;
      if (form.wrote[name]) carry(wordsEntry(name, left));
      var answer = answers[index];
      var mark = TYPED_QUESTION + group.name;
      var typed = answer.changed && group.controls.some(holdsWords) && answer.values.join("") !== "";
      if (typed || form.carried[mark]) carry({ name: mark, values: [], changed: typed });
    });
  }
  function keptEntries() {
    var kept = Object.keys(form.kept).map(function (name) { return wordsEntry(name, form.kept[name]); });
    return kept.concat(Object.keys(form.carried).map(function (name) { return form.carried[name]; }));
  }
  function takeKept(answers) {
    answers.forEach(function (entry) {
      if (!entry) return;
      if (starts(entry.name, KEPT)) {
        var text = entryWords(entry);
        if (text) form.kept[entry.name] = text;
      } else if (starts(entry.name, SENT) || starts(entry.name, TYPED_QUESTION) || (starts(entry.name, TYPED) && !form.wrote[entry.name])) form.carried[entry.name] = entry;
    });
  }
  function wasTyped(name) {
    var mark = form.carried[TYPED_QUESTION + name];
    return Boolean(mark && mark.changed);
  }
  // Typed words never go where the person cannot see them: a field of their
  // question's name that is hidden now would send them unseen.
  function hidesWords(group) {
    return wasTyped(group.name) && !group.controls.some(function (control) { return kindOf(control) !== "hidden"; });
  }
  function heldIn(group, text) {
    if (!group || group.staged) return false;
    return group.controls.some(function (control) { return holdsWords(control) && control.value === text; })
      || writeInRows(group).some(function (row) { return typedOf(row) === text; });
  }
  // Words the answer cut or left out go back whole into their question's own
  // Something else field, which stays hidden until its row is picked. A picked
  // row whose field holds other words keeps those.
  function giveBack(row, text) {
    var field = wasSent(text) ? null : writeInField(row);
    if (!field || (rowPicked(row) && text.indexOf(field.value) !== 0)) return;
    field.value = text;
    showCount(field);
  }
  // The words of a new document's draft that no field of it took.
  function keepUnheld(answers) {
    var byName = {};
    var groups = questions();
    groups.forEach(function (group) { byName[group.name] = group; });
    answers.forEach(function (answer) {
      if (!answer || answer.changed !== true || answer.json || answer.skipped || !Array.isArray(answer.values)) return;
      if (typeof answer.name !== "string" || starts(answer.name, OPENED) || answer.name === LAST_QUESTION) return;
      // An option always carries a label, so a value with none was typed.
      var texts = !wasTyped(answer.name) ? [] : answer.values.map(String).filter(function (value, i) { return !answer.labels || answer.labels[i] === ""; });
      var whole = entryWords(form.carried[TYPED + "?" + answer.name]);
      if (typeof answer.written === "string" && whole.indexOf(answer.written) !== 0) texts.push(answer.written);
      texts.forEach(function (text) {
        if (!heldIn(byName[answer.name], text)) keepWords(text);
      });
    });
    Object.keys(form.carried).forEach(function (name) {
      if (!starts(name, TYPED)) return;
      var text = entryWords(form.carried[name]);
      var group = byName[name.slice(TYPED.length + 1)];
      if (!text) return;
      var row = name.charAt(TYPED.length) === "?" && group ? writeInRows(group)[0] : null;
      if (row) {
        giveBack(row, text);
        return;
      }
      if (starts(name, TYPED + "#") && !wasSent(text) && inSetting(groups, text)) {
        // Held with no field of this version showing them: named by the
        // words, since another field may stand at their old place now.
        if (!takesBack(groups, text)) {
          var held = TYPED + "#" + textKey(text);
          if (held === name) return;
          carry(wordsEntry(held, text));
        }
      } else keepWords(text);
      carry({ name: name, values: [], changed: false });
    });
    // Another window's draft can fill a field with words this one kept, and a
    // reply can take ones copied out of the block.
    Object.keys(form.kept).forEach(function (name) {
      var text = form.kept[name];
      if (!wasSent(text) && !groups.some(function (group) { return heldIn(group, text); }) && !takesBack(groups, text)) return;
      delete form.kept[name];
      carry({ name: name, values: [], changed: false });
    });
  }
  function drawKept() {
    Object.keys(form.kept).forEach(function (name) {
      if (form.keptDrawn[name]) return;
      form.keptDrawn[name] = true;
      if (!form.keptBlock) {
        form.keptBlock = document.createElement("section");
        form.keptBlock.setAttribute("data-inf-kept-words", "");
        var heading = document.createElement("p");
        heading.className = OWN + "-muted";
        heading.id = "inf-kept-words-heading";
        heading.textContent = document.documentElement.getAttribute(${JSON.stringify(FRAME_KEPT_WORDS_ATTRIBUTE)}) || "";
        form.keptBlock.setAttribute("aria-labelledby", heading.id);
        form.keptBlock.appendChild(heading);
        document.body.appendChild(form.keptBlock);
      }
      var block = document.createElement("div");
      block.setAttribute("data-inf-copy", "");
      block.setAttribute("dir", "auto");
      block.textContent = form.kept[name];
      form.keptBlock.appendChild(block);
    });
  }`;
