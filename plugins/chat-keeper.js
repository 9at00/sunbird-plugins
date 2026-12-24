// @description Right click a chat to save all of it on this computer, then read, search and copy it with /chats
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

  const PAGE = 15;
  const PAUSE = 1000; // between requests, to stay well under Discord's limits
  // A chat is { name, people: [name], done, messages: [[id, index in people, text]] }, oldest first
  const keep = (id, chat) => phoenix.storage.set(`chat:${id}`, chat);
  const chatOf = (id) => phoenix.storage.get(`chat:${id}`);
  const ids = () => phoenix.storage.keys().filter((key) => key.startsWith("chat:")).map((key) => key.slice(5));
  const older = (a, b) => a.length < b.length || (a.length === b.length && a < b);
  const dateOf = (id) => new Date(Math.floor(Number(id) / 4194304) + 1420070400000).toISOString().slice(0, 16).replace("T", " ");

  let panel = null;
  let saving = null; // { id, name, count, stop } while one is being saved
  let unloaded = false;

  function show(title, sections) {
    if (panel?.update({ title, sections })) return;
    panel = phoenix.ui.showFloatingPanel({ title, sections, width: 460, onClose: () => (panel = null) });
  }

  function textOf(message) {
    const parts = [message.content];
    for (const file of message.attachments ?? []) parts.push(`[${file.filename}] ${file.url}`);
    for (const sticker of message.sticker_items ?? []) parts.push(`[sticker: ${sticker.name}]`);
    for (const embed of message.embeds ?? []) if (!message.content) parts.push([embed.title, embed.description].filter(Boolean).join("\n"));
    if (message.call) parts.push("[call]");
    return parts.filter(Boolean).join("\n") || "[no text]";
  }

  async function fetchPage(channel, before) {
    for (;;) {
      const response = await phoenix.discord.get(`/channels/${channel}/messages?limit=100${before ? `&before=${before}` : ""}`);
      if (response.ok) return response.json(); // newest first
      if (response.status !== 429) throw new Error(`Discord answered ${response.status}`);
      await phoenix.sleep(Math.ceil((response.json()?.retry_after ?? 5) * 1000) + 500);
    }
  }

  async function nameOf(channel) {
    const [row] = await phoenix.stores.sql(
      `SELECT json_extract(CAST(v AS TEXT), '$.name') AS name, json_extract(CAST(v AS TEXT), '$.recipient_ids[0]') AS user FROM channels WHERE k LIKE ?`,
      `%:${pad(channel)}`);
    if (row?.name) return row.name;
    if (!row?.user) return "Chat";
    const [user] = await phoenix.stores.sql(
      "SELECT json_extract(CAST(v AS TEXT), '$.global_name') AS shown, json_extract(CAST(v AS TEXT), '$.username') AS name FROM users WHERE k = ?", pad(row.user));
    return user?.shown || user?.name || "Chat";
  }

  function showSaving() {
    show(`Saving ${saving.name}`, [
      { type: "text", text: `${saving.count} messages so far. You can keep using Discord.` },
      { type: "buttons", buttons: [{ label: "Stop", danger: true, onPress: () => (saving.stop = true) }] },
    ]);
  }

  // Reads back from `before` until `until`, the start of the chat, or Stop. Tells whether it got there
  async function readBack(channel, people, before, until) {
    const got = [];
    for (;;) {
      const page = await fetchPage(channel, before);
      for (const message of page) {
        if (until && !older(until, message.id)) return { got: got.reverse(), whole: true };
        const author = message.author?.global_name || message.author?.username || "Unknown";
        if (!people.includes(author)) people.push(author);
        got.push([message.id, people.indexOf(author), textOf(message)]);
      }
      saving.count += page.length;
      if (page.length < 100) return { got: got.reverse(), whole: true };
      if (unloaded || saving.stop) return { got: got.reverse(), whole: false };
      showSaving();
      before = page.at(-1).id;
      await phoenix.sleep(PAUSE);
    }
  }

  async function save(channel) {
    if (saving) return phoenix.ui.toast(`Still saving ${saving.name}`);
    saving = { name: "chat", count: 0, stop: false };
    try {
      saving.name = await nameOf(channel);
      showSaving();
      const chat = chatOf(channel) ?? { people: [], done: false, messages: [] };
      chat.name = saving.name;
      const newest = chat.messages.at(-1)?.[0];
      if (newest) {
        // New messages join only when none are missing in between
        const { got, whole } = await readBack(channel, chat.people, null, newest);
        if (whole) chat.messages.push(...got);
      }
      if (!chat.done && !saving.stop) {
        const { got, whole } = await readBack(channel, chat.people, chat.messages[0]?.[0], null);
        chat.messages = [...got, ...chat.messages];
        chat.done = whole;
      }
      if (unloaded) return;
      keep(channel, chat);
      phoenix.ui.toast(`Saved ${chat.messages.length} messages`);
      read(channel);
    } catch (err) {
      phoenix.log.error(err);
      phoenix.ui.toast(`Could not save: ${err?.message ?? err}`);
      panel?.close();
      panel = null;
    } finally {
      saving = null;
    }
  }

  const asText = (chat) => chat.messages.map(([id, by, text]) => `[${dateOf(id)}] ${chat.people[by]}: ${text}`).join("\n");

  function read(id, wanted = "", back = 0) {
    const chat = chatOf(id);
    if (!chat) return list();
    const key = wanted.trim().toLowerCase();
    const found = key ? chat.messages.filter(([, by, text]) => `${chat.people[by]} ${text}`.toLowerCase().includes(key)) : chat.messages;
    const end = found.length - back * PAGE;
    const start = Math.max(0, end - PAGE);
    const turn = [{ label: "All chats", onPress: list }];
    if (start > 0) turn.push({ label: "Older", primary: true, onPress: () => read(id, wanted, back + 1) });
    if (back > 0) turn.push({ label: "Newer", primary: true, onPress: () => read(id, wanted, back - 1) });
    if (found.length > PAGE) turn.push({ label: "Oldest", onPress: () => read(id, wanted, Math.ceil(found.length / PAGE) - 1) });
    show(`${chat.name} (${chat.messages.length})`, [
      { type: "field", title: "Search", value: wanted, onInput: (text) => read(id, text) },
      { type: "buttons", buttons: turn },
      ...(found.length ? [] : [{ type: "text", text: "Nothing here." }]),
      ...found.slice(start, end).map(([message, by, text]) => ({
        type: "text",
        title: `${chat.people[by]} · ${dateOf(message)} UTC`,
        text: text.length > 500 ? `${text.slice(0, 499)}…` : text,
      })),
    ]);
  }

  function list() {
    if (saving) return showSaving();
    const rows = ids().flatMap((id) => {
      const chat = chatOf(id);
      return [
        { type: "text", title: chat.name, text: `${chat.messages.length} messages${chat.done ? "" : ", stopped before the start"}` },
        {
          type: "buttons",
          buttons: [
            { label: "Read", primary: true, onPress: () => read(id) },
            { label: "Update", onPress: () => save(id) },
            { label: "Copy all", onPress: () => (phoenix.ui.copy(asText(chatOf(id))), phoenix.ui.toast("Copied. Paste it into any text file")) },
            { label: "Remove", danger: true, onPress: () => (phoenix.storage.delete(`chat:${id}`), list()) },
          ],
        },
      ];
    });
    show("Saved chats", rows.length ? rows : [{ type: "text", text: "Right click a chat and pick Save chat." }]);
  }

  const here = onChat("Save chat", "res://ic_mana_download", save);
  phoenix.commands.register({ name: "savechat", description: "Saves all of this chat on this computer", execute: (_, ctx) => void here(ctx) });
  phoenix.commands.register({ name: "chats", description: "Shows the chats you saved", execute: () => list() });
  phoenix.onUnload(() => {
    unloaded = true;
    panel?.close();
  });
})();
