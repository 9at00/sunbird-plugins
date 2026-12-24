// @description Right click a message to jump to the first reply it got
// @version 1.0.0
// @author 9at & Claude
// @permissions gateway
// @platform desktop
// @min-sunbird 2026.12.21

(() => {
  const pad = (id) => String(id).padStart(20, "0");

  async function find({ messageId, message }) {
    const here = phoenix.here();
    const channel = message?.channel_id ?? here.channelId;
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
      const guild = message?.guild_id ?? (here.channelId === channel ? here.guildId : null);
      phoenix.ui.openUrl(`discord://-/channels/${guild ?? "@me"}/${channel}/${reply.id}`);
    } catch (err) {
      phoenix.log.error(err);
      phoenix.ui.toast("Could not search the messages");
    }
  }

  phoenix.ui.addMessageAction({ label: "First reply", icon: "res://ic_mana_arrow_angle_left_up", onPress: find });
})();
