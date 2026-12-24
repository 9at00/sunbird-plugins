// @description Right click a message to copy it as a quote with who said it, when, and a link
// @version 1.0.0
// @author 9at & Claude
// @permissions gateway
// @platform desktop
// @min-sunbird 2026.12.21

(() => {
  // The server a channel is in, or null for a DM. phoenix.here() leaves it out on some builds
  async function guildOf(channel) {
    const [row] = await phoenix.stores.sql("SELECT k FROM channels WHERE k LIKE ?", `%:${String(channel).padStart(20, "0")}`);
    return row ? row.k.split(":")[0].replace(/^0+/, "") || null : null;
  }

  async function quote({ message }) {
    if (!message) return phoenix.ui.toast("That message is not loaded yet");
    const guild = await guildOf(message.channel_id);
    const text = message.content || (message.attachments ?? []).map((file) => `[${file.filename}]`).join(" ") || "[no text]";
    const author = message.author?.global_name || message.author?.username || "Unknown";
    const time = Math.floor(new Date(message.timestamp).getTime() / 1000);
    phoenix.ui.copy([
      ...text.split("\n").map((line) => `> ${line}`),
      `**${author}** · <t:${time}:f> · https://discord.com/channels/${guild ?? "@me"}/${message.channel_id}/${message.id}`,
    ].join("\n"));
    phoenix.ui.toast("Quote copied");
  }

  phoenix.ui.addMessageAction({ label: "Copy quote", icon: "res://ic_mana_copy", onPress: quote });
})();
