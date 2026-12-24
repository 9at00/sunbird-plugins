// @description Keep the texts you often paste, and copy any of them from /snippets
// @version 1.0.0
// @author 9at & Claude
// @permissions gateway
// @platform desktop
// @min-sunbird 2026.12.21

(() => {
  const all = () => phoenix.storage.get("snippets") ?? [];
  let panel = null;
  let draft = "";

  function change(snippets) {
    phoenix.storage.set("snippets", snippets);
    draw();
  }

  function add() {
    const text = draft.trim();
    if (!text) return phoenix.ui.toast("Write something first");
    if (all().includes(text)) return phoenix.ui.toast("You already have that one");
    draft = "";
    change([text, ...all()]);
  }

  function draw() {
    const sections = [
      { type: "field", title: "New snippet", value: draft, multiline: true, onInput: (text) => (draft = text) },
      { type: "buttons", buttons: [{ label: "Add", primary: true, onPress: add }] },
      ...all().flatMap((text) => [
        { type: "text", text: text.length > 200 ? `${text.slice(0, 199)}…` : text },
        {
          type: "buttons",
          buttons: [
            { label: "Copy", onPress: () => (phoenix.ui.copy(text), phoenix.ui.toast("Copied")) },
            { label: "Remove", danger: true, onPress: () => change(all().filter((other) => other !== text)) },
          ],
        },
      ]),
    ];
    const title = `Snippets (${all().length})`;
    if (panel?.update({ title, sections })) return;
    panel = phoenix.ui.showFloatingPanel({ title, sections, width: 400, onClose: () => (panel = null) });
  }

  phoenix.commands.register({ name: "snippets", description: "Shows the texts you keep for pasting", execute: () => draw() });
  phoenix.onUnload(() => panel?.close());
})();
