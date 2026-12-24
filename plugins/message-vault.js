// @description Save any message with a right click, and find it again with /saved. Kept only on this computer
// @version 1.0.0
// @author 9at & Claude
// @permissions gateway
// @platform desktop
// @min-sunbird 2026.12.21

(() => {
  const LIMIT = 200;
  const SHOWN = 25;
  const all = () => phoenix.storage.get("messages") ?? []; // newest first
  let panel = null;
  let filter = "";

  const textOf = (message) =>
    message.content || (message.attachments ?? []).map((file) => `[${file.filename}]`).join(" ") || "(no text)";
  const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

  function change(messages) {
    phoenix.storage.set("messages", messages);
    panel?.update({ title: title(), sections: sections() });
  }

  const title = () => `Saved messages (${all().length})`;

  function sections() {
    const wanted = filter.trim().toLowerCase();
    const found = all().filter((one) => `${one.author} ${one.text}`.toLowerCase().includes(wanted));
    const rows = [{ type: "field", title: "Search", value: filter, onInput: search }];
    if (!found.length) rows.push({ type: "text", text: all().length ? "Nothing matches." : "Right click a message and pick Save." });
    for (const one of found.slice(0, SHOWN)) {
      rows.push({ type: "text", title: `${one.author} · ${one.date}`, text: clip(one.text, 300) });
      rows.push({
        type: "buttons",
        buttons: [
          { label: "Jump", primary: true, onPress: () => phoenix.ui.openUrl(`discord://-/channels/${one.guild ?? "@me"}/${one.channel}/${one.id}`) },
          { label: "Copy", onPress: () => (phoenix.ui.copy(one.text), phoenix.ui.toast("Copied")) },
          { label: "Remove", danger: true, onPress: () => change(all().filter((other) => other.id !== one.id)) },
        ],
      });
    }
    if (found.length > SHOWN) rows.push({ type: "text", text: `${found.length - SHOWN} more. Search to narrow it down.` });
    return rows;
  }

  function search(text) {
    filter = text;
    panel?.update({ title: title(), sections: sections() });
  }

  function open() {
    panel?.close();
    filter = "";
    panel = phoenix.ui.showFloatingPanel({ title: title(), width: 420, sections: sections(), onClose: () => (panel = null) });
  }

  function save({ message }) {
    if (!message) return phoenix.ui.toast("That message is not loaded yet");
    if (all().some((one) => one.id === message.id)) return phoenix.ui.toast("Already saved");
    if (all().length >= LIMIT) return phoenix.ui.toast(`Full: ${LIMIT} messages. Remove some with /saved`);
    const here = phoenix.here();
    change([
      {
        id: message.id,
        channel: message.channel_id,
        guild: message.guild_id ?? (here.channelId === message.channel_id ? here.guildId : null),
        author: message.author?.global_name || message.author?.username || "Unknown",
        date: String(message.timestamp ?? "").slice(0, 10),
        text: textOf(message),
      },
      ...all(),
    ]);
    phoenix.ui.toast("Saved. See it with /saved");
  }

  phoenix.ui.addMessageAction({ label: "Save", icon: "res://ic_mana_bookmark", onPress: save });
  phoenix.commands.register({ name: "saved", description: "Shows the messages you saved", execute: () => open() });
  phoenix.onUnload(() => panel?.close());
})();
