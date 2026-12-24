// @description Right click a chat to jump to the very first message in it, or use /first in an open one
// @version 1.0.0
// @author 9at & Claude
// @permissions gateway discord-read
// @platform desktop
// @min-sunbird 2026.12.21

(() => {
  const pad = (id) => String(id).padStart(20, "0");
  const dms = new Map(); // user id -> their DM's channel id

  async function loadDms() {
    const rows = await phoenix.stores.sql(
      `SELECT json_extract(CAST(v AS TEXT), '$.id') AS id, json_extract(CAST(v AS TEXT), '$.recipient_ids[0]') AS user
        FROM channels WHERE k < ? AND json_extract(CAST(v AS TEXT), '$.type') = 1`, `${pad(1)}:`);
    for (const { id, user } of rows) if (user) dms.set(String(user), String(id));
  }

  // Asked while a menu opens, so a DM started since shows from the next time
  function hasDm(user) {
    loadDms().catch((err) => phoenix.log.warn("no DMs:", err?.message ?? err));
    return dms.has(user);
  }

  // The server a channel is in, or null for a DM or group
  async function guildOf(channel) {
    const [row] = await phoenix.stores.sql("SELECT k FROM channels WHERE k LIKE ?", `%:${pad(channel)}`);
    return row ? row.k.split(":")[0].replace(/^0+/, "") || null : null;
  }

  function onChat(label, icon, run) {
    const start = (channel) =>
      channel ? run(String(channel)).catch((err) => (phoenix.log.error(err), phoenix.ui.toast("Something went wrong"))) : phoenix.ui.toast("Open a chat first");
    phoenix.ui.addMenuAction?.({ target: "user", label, icon, visible: (ctx) => hasDm(ctx.id), onPress: (ctx) => start(dms.get(ctx.id)) });
    try {
      phoenix.ui.addMenuAction?.({ target: "channel", label, icon, onPress: (ctx) => start(ctx.id) });
    } catch (err) {
      // Some Discord builds take no rows in the channel menu, so the command covers channels there
      phoenix.log.warn(err?.message ?? err);
    }
    loadDms().catch((err) => phoenix.log.warn("no DMs:", err?.message ?? err));
    return (ctx) => start(ctx?.channelId ?? phoenix.here().channelId);
  }

  async function first(channel) {
    const response = await phoenix.discord.get(`/channels/${channel}/messages?after=0&limit=1`);
    if (!response.ok) return phoenix.ui.toast("Discord does not let you read this chat");
    const [message] = response.json();
    if (!message) return phoenix.ui.toast("This chat has no messages");
    phoenix.ui.openUrl(`discord://-/channels/${(await guildOf(channel)) ?? "@me"}/${channel}/${message.id}`);
  }

  const here = onChat("First message", "res://ic_mana_arrow_large_up", first);
  phoenix.commands.register({ name: "first", description: "Jumps to the first message in this chat", execute: (_, ctx) => void here(ctx) });
})();
