// @description Write a private note on anyone with a right click, and find everyone again with /people. Kept only on this computer
// @version 1.0.0
// @author 9at & Claude
// @permissions gateway
// @platform desktop
// @min-sunbird 2026.12.21

(() => {
  const all = () => phoenix.storage.get("people") ?? {}; // user id -> { name, note, at }
  let list = null;
  let editor = null;

  async function nameOf(id) {
    try {
      const [row] = await phoenix.stores.sql(
        "SELECT json_extract(CAST(v AS TEXT), '$.global_name') AS shown, json_extract(CAST(v AS TEXT), '$.username') AS name FROM users WHERE k = ?",
        String(id).padStart(20, "0"),
      );
      return row?.shown || row?.name || id;
    } catch (err) {
      phoenix.log.warn("no name:", err?.message ?? err);
      return id;
    }
  }

  function change(id, person) {
    const people = { ...all() };
    if (person) people[id] = person;
    else delete people[id];
    phoenix.storage.set("people", people);
    list?.update({ title: title(), sections: sections() });
  }

  async function edit(id) {
    const old = all()[id];
    const name = await nameOf(id);
    let note = old?.note ?? "";
    editor?.close();
    const save = () => {
      change(id, { name, note: note.trim(), at: old?.at ?? new Date().toISOString().slice(0, 10) });
      close();
      phoenix.ui.toast(`Saved ${name}`);
    };
    const close = () => {
      editor?.close();
      editor = null;
    };
    const buttons = [{ label: "Save", primary: true, onPress: save }];
    if (old) buttons.push({ label: "Remove", danger: true, onPress: () => (change(id, null), close()) });
    editor = phoenix.ui.showFloatingPanel({
      title: name,
      sections: [
        { type: "field", title: "Note", value: note, multiline: true, onInput: (text) => (note = text) },
        { type: "buttons", buttons },
      ],
      onClose: () => (editor = null),
    });
  }

  const title = () => `People (${Object.keys(all()).length})`;

  function sections() {
    const people = Object.entries(all()).sort(([, a], [, b]) => a.name.localeCompare(b.name));
    if (!people.length) return [{ type: "text", text: "Right click someone and pick Note." }];
    return people.flatMap(([id, person]) => [
      { type: "text", title: `${person.name} · ${person.at}`, text: person.note || "(no note)" },
      {
        type: "buttons",
        buttons: [
          { label: "Edit", primary: true, onPress: () => edit(id) },
          { label: "Copy ID", onPress: () => (phoenix.ui.copy(id), phoenix.ui.toast("Copied")) },
          { label: "Remove", danger: true, onPress: () => change(id, null) },
        ],
      },
    ]);
  }

  function open() {
    list?.close();
    list = phoenix.ui.showFloatingPanel({ title: title(), width: 420, sections: sections(), onClose: () => (list = null) });
  }

  phoenix.ui.addMenuAction?.({ target: "user", label: "Note", icon: "res://ic_mana_pencil", onPress: (ctx) => edit(ctx.id) });
  phoenix.commands.register({ name: "people", description: "Shows the people you wrote notes on", execute: () => open() });
  phoenix.onUnload(() => {
    list?.close();
    editor?.close();
  });
})();
