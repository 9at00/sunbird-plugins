# Sunbird plugins

Small plugins for [Sunbird](https://github.com/sunbird-tools/sunbird), the Discord Phoenix mod. Desktop only. Everything they keep stays on your computer, and none of them sends a message. `first-message` and `chat-keeper` ask Discord for messages as you, read only.

| Plugin | What it does | Where |
|---|---|---|
| `first-message` | Jumps to the very first message in a chat | Right click a person or channel → **First message**, or `/first` |
| `chat-keeper` | Saves a whole chat to read, search and copy later. Pictures and files are kept as links, which expire | Right click a person or channel → **Save chat**, or `/savechat`, then `/chats` |
| `message-vault` | Saves messages so you can search them and jump back | Right click a message → **Save**, then `/saved` |
| `people-notes` | Keeps a private note on anyone | Right click a person → **Note**, then `/people` |
| `first-reply` | Jumps to the first reply a message got, among the messages loaded on your computer | Right click a message → **First reply** |
| `copy-quote` | Copies a message as a quote with who said it, when, and a link | Right click a message → **Copy quote** |
| `snippets` | Keeps the texts you often paste | `/snippets` |

## Install

1. In Discord, open **Settings → Sunbird → Plugin Catalog → Add Repository**.
2. Paste `https://raw.githubusercontent.com/9at00/sunbird-plugins/main/external.json`
3. Install the ones you want. Installed this way, they update on their own.

## More

[voice-replay](https://github.com/9at00/voice-replay) saves the last seconds of your voice channel.

## Test

`node test/sim.js` runs every plugin against a fake Discord (Node.js 22.5 or newer).
