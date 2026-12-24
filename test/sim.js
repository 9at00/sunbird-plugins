// Runs each plugin against a fake Discord with a real SQLite cache: node test/sim.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { DatabaseSync } = require("node:sqlite");
const settle = () => new Promise((done) => setTimeout(done, 10));
const pad = (id) => String(id).padStart(20, "0");

function run(name, { channelMenu = true } = {}) {
  // Sunbird refuses the whole plugin over one permission it does not know, and splits them on spaces only
  const [, permissions] = fs.readFileSync(path.join(__dirname, "../plugins", `${name}.js`), "utf8").match(/@permissions (.*)/);
  for (const one of permissions.trim().split(/\s+/)) assert(["gateway", "discord-read"].includes(one), `unknown permission ${one}`);
  const db = new DatabaseSync(":memory:");
  for (const table of ["users", "messages", "channels"]) db.exec(`CREATE TABLE ${table} (k TEXT PRIMARY KEY, v BLOB)`);
  const w = { actions: {}, menu: {}, commands: {}, panels: [], toasts: [], kept: {}, asked: [], here: { channelId: "5", guildId: null, userId: "1" } };
  w.put = (table, key, value) => db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (?, ?)`).run(key, Buffer.from(JSON.stringify(value)));
  w.put("channels", `${pad(9)}:${pad(5)}`, { id: "5", type: 0, name: "general" });
  const phoenix = {
    here: () => w.here,
    log: { info() {}, warn() {}, error: (err) => (w.error = err) },
    storage: { get: (key) => w.kept[key] && JSON.parse(w.kept[key]), set: (key, value) => (w.kept[key] = JSON.stringify(value)), keys: () => Object.keys(w.kept), delete: (key) => delete w.kept[key] },
    sleep: async () => w.onSleep?.(),
    discord: { get: async (path) => (w.asked.push(path), w.answer(path)) },
    stores: { sql: async (query, ...args) => db.prepare(query).all(...args) },
    commands: { register: (one) => (w.commands[one.name] = one) },
    onUnload() {},
    ui: {
      addMessageAction: (one) => (w.actions[one.label] = one),
      addMenuAction: (one) => {
        if (one.target === "channel" && !channelMenu) throw new Error("the channel menu is not hooked in this build");
        w.menu[one.label] = { ...w.menu[one.label], [one.target]: one };
      },
      openUrl: (url) => (w.opened = url),
      copy: (text) => (w.copied = text),
      toast: (text) => w.toasts.push(text),
      showFloatingPanel(options) {
        const panel = { ...options };
        w.panels.push(panel);
        return { update: (next) => w.panels.includes(panel) && !!Object.assign(panel, next), close: () => w.panels.splice(w.panels.indexOf(panel), 1) };
      },
    },
  };
  new Function("phoenix", fs.readFileSync(path.join(__dirname, "..", "plugins", `${name}.js`), "utf8"))(phoenix);
  w.press = (label, at = 0) => w.panels.at(-1).sections.filter((one) => one.type === "buttons").flatMap((one) => one.buttons).filter((one) => one.label === label)[at].onPress();
  w.texts = () => w.panels.at(-1).sections.filter((one) => one.type === "text").map((one) => one.text);
  return w;
}

const message = (id, content, extra) => ({ id, channel_id: "5", content, timestamp: "2026-12-24T10:00:00Z", author: { username: "sam" }, ...extra });

const tests = {
  async "message-vault"(w) {
    w.actions.Save.onPress({ message: message("10", "hello") });
    w.actions.Save.onPress({ message: message("10", "hello") });
    w.actions.Save.onPress({ message: message("11", "", { attachments: [{ filename: "cat.png" }] }) });
    w.actions.Save.onPress({});
    assert.deepEqual(w.toasts.slice(1), ["Already saved", "Saved. See it with /saved", "That message is not loaded yet"]);
    assert.equal(w.commands.saved.execute(), undefined); // nothing is sent
    assert.deepEqual(w.texts(), ["[cat.png]", "hello"]);
    w.press("Jump", 1);
    await settle();
    assert.equal(w.opened, "discord://-/channels/9/5/10");
    w.panels[0].sections[0].onInput("HELL");
    assert.deepEqual(w.texts(), ["hello"]);
    w.press("Remove");
    assert.deepEqual(w.texts(), ["Nothing matches."]);
    assert.equal(w.panels[0].title, "Saved messages (1)");
  },
  async "people-notes"(w) {
    w.put("users", pad("7"), { username: "sam", global_name: "Sam" });
    w.menu.Note.user.onPress({ id: "7" });
    await settle();
    assert.equal(w.panels[0].title, "Sam");
    w.panels[0].sections[0].onInput(" good at chess ");
    w.press("Save");
    assert.equal(w.panels.length, 0);
    assert.equal(w.commands.people.execute(), undefined);
    assert.deepEqual(w.texts(), ["good at chess"]);
    w.press("Copy ID");
    assert.equal(w.copied, "7");
    w.press("Remove");
    assert.deepEqual(w.texts(), ["Right click someone and pick Note."]);
  },
  async "first-reply"(w) {
    const reply = (id, to, channel = "5", type = 19) => w.put("messages", `${pad(channel)}:${pad(id)}`, { id, type, message_reference: { message_id: to } });
    reply("30", "10");
    reply("20", "10");
    reply("15", "10", "5", 0); // a forward
    reply("12", "10", "6"); // another channel
    w.actions["First reply"].onPress({ messageId: "10", message: message("10", "x") });
    await settle();
    assert.equal(w.opened, "discord://-/channels/9/5/20");
    w.actions["First reply"].onPress({ messageId: "30", message: message("30", "x") });
    await settle();
    assert.deepEqual(w.toasts, ["No reply among the loaded messages"]);
  },
  async "first-message"(w) {
    chats(w, 250);
    assert(!w.menu["First message"].user.visible({ id: "7" })); // a DM started since shows from the next time
    await settle();
    assert(w.menu["First message"].user.visible({ id: "7" }) && !w.menu["First message"].user.visible({ id: "8" }));
    w.menu["First message"].user.onPress({ id: "7" });
    await settle();
    assert.equal(w.opened, "discord://-/channels/@me/50/1000");
    w.menu["First message"].channel.onPress({ id: "5" });
    await settle();
    assert.equal(w.opened, "discord://-/channels/9/5/1000");
    w.opened = null;
    w.here = {};
    assert.equal(w.commands.first.execute("", { channelId: "5" }), undefined);
    await settle();
    assert.equal(w.opened, "discord://-/channels/9/5/1000");
    w.here = { channelId: "5" };
    w.answer = () => reply([]);
    w.commands.first.execute();
    await settle();
    w.answer = () => ({ ok: false, status: 403 });
    w.commands.first.execute();
    await settle();
    assert.deepEqual(w.toasts, ["This chat has no messages", "Discord does not let you read this chat"]);
  },
  async "first-message, without a channel menu"(w) {
    assert(w.commands.first && w.menu["First message"].user);
  },
  async "chat-keeper"(w) {
    const history = chats(w, 250);
    const saved = () => JSON.parse(w.kept["chat:50"]);
    const save = async () => (w.menu["Save chat"].user.onPress({ id: "7" }), await settle());
    const complete = () => assert.deepEqual(saved().messages.map(([id]) => id), history.map((one) => one.id));
    w.menu["Save chat"].user.visible({ id: "7" });
    await settle();
    // Stopped after the first page, then carried on
    w.onSleep = () => w.press("Stop");
    await save();
    assert.equal(saved().done, false);
    assert.equal(saved().messages.length, 200);
    w.onSleep = null;
    await save();
    assert.equal(saved().done, true);
    complete();
    // Only what is new is fetched, through a rate limit
    history.push(message("1250", "newest one"));
    const { answer } = w;
    w.answer = () => ((w.answer = answer), { ok: false, status: 429, json: () => ({ retry_after: 1 }) });
    w.asked.length = 0;
    await save();
    assert.equal(w.asked.length, 2);
    complete();
    assert.equal(w.panels.length, 1);
    assert.equal(w.panels[0].title, "Sam (251)");
    assert.equal(w.texts().at(-1), "newest one");
    w.press("Oldest");
    assert.equal(w.texts()[0], "text 0");
    w.panels[0].sections[0].onInput("TEXT 24");
    assert.equal(w.texts().length, 11);
    w.commands.chats.execute();
    w.press("Copy all");
    assert.equal(w.copied.split("\n").length, 251);
    w.press("Remove");
    assert.deepEqual(w.texts(), ["Right click a chat and pick Save chat."]);
    // A chat it may not read leaves nothing behind
    w.answer = () => ({ ok: false, status: 403 });
    await save();
    assert.equal(w.toasts.at(-1), "Could not save: Discord answered 403");
    assert.deepEqual([w.kept, w.panels.length], [{}, 0]);
    w.error = undefined;
  },
  async "copy-quote"(w) {
    w.actions["Copy quote"].onPress({ message: message("10", "one\ntwo") });
    await settle();
    assert.equal(w.copied, "> one\n> two\n**sam** · <t:1798106400:f> · https://discord.com/channels/9/5/10");
  },
  async snippets(w) {
    assert.equal(w.commands.snippets.execute(), undefined);
    w.press("Add");
    w.panels[0].sections[0].onInput(" hello ");
    w.press("Add");
    assert.deepEqual([w.texts(), w.panels[0].sections[0].value], [["hello"], ""]);
    w.press("Copy");
    assert.equal(w.copied, "hello");
    w.press("Remove");
    assert.deepEqual([w.texts(), w.toasts], [[], ["Write something first", "Copied"]]);
  },
};

const reply = (value) => ({ ok: true, status: 200, json: () => value });

// A DM with Sam and a server channel, both holding `count` messages
function chats(w, count) {
  w.put("users", pad("7"), { username: "sam", global_name: "Sam" });
  w.put("channels", `${pad(0)}:${pad(50)}`, { id: "50", type: 1, recipient_ids: ["7"] });
  const history = Array.from({ length: count }, (_, at) => message(String(1000 + at), `text ${at}`));
  w.answer = (path) => {
    const query = Object.fromEntries(path.split("?")[1].split("&").map((one) => one.split("=")));
    if (query.after) return reply(history.slice(0, query.limit));
    return reply(history.filter((one) => !query.before || Number(one.id) < Number(query.before)).slice(-query.limit).reverse());
  };
  return history;
}

(async () => {
  for (const [name, test] of Object.entries(tests)) {
    const w = run(name.split(",")[0], { channelMenu: !name.includes("without") });
    await test(w);
    assert.equal(w.error, undefined);
    console.log("ok", name);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
