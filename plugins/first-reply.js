// @description Right click a message to jump to the first reply it got
// @version 1.0.1
// @author 9at & Claude
// @permissions gateway
// @platform desktop
// @min-sunbird 2026.12.21

(() => {
  const pad = (id) => String(id).padStart(20, "0");

  // The server a channel is in, or null for a DM. phoenix.here() leaves it out on some builds
  async function guildOf(channel) {
    const [row] = await phoenix.stores.sql("SELECT k FROM channels WHERE k LIKE ?", `%:${String(channel).padStart(20, "0")}`);
    return row ? row.k.split(":")[0].replace(/^0+/, "") || null : null;
  }

  async function find({ messageId, message }) {
    const channel = message?.channel_id ?? phoenix.here().channelId;
    if (!channel) return phoenix.ui.toast("Could not tell which channel this is");
    try {
      // Only messages Discord keeps on this computer can be searched
      const [reply] = await phoenix.stores.sql(
        `SELECT json_extract(CAST(v AS TEXT), '$.id') AS id FROM messages
          WHERE k > ? AND k < ? AND json_extract(CAST(v AS TEXT), '$.message_reference.message_id') = ?
            AND json_extract(CAST(v AS TEXT), '$.type') = 19
          ORDER BY k LIMIT 1`,
        `${pad(channel)}:${pad(messageId)}`, `${pad(channel)}:~`, messageId);
      if (!reply) return phoenix.ui.toast("No reply among the loaded messages");
      phoenix.ui.openUrl(`discord://-/channels/${(await guildOf(channel)) ?? "@me"}/${channel}/${reply.id}`);
    } catch (err) {
      phoenix.log.error(err);
      phoenix.ui.toast("Could not search the messages");
    }
  }

  phoenix.ui.addMessageAction({ label: "First reply", icon: "res://ic_mana_arrow_angle_left_up", onPress: find });
})();
