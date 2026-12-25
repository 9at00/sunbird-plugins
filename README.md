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
| `voice-replay` | Saves the last seconds of your voice channel to a file (Windows) | The button beside Mute, or Alt+R |

## Install

1. In Discord, open **Settings → Sunbird → Plugin Catalog → Add Repository**.
2. Paste `https://raw.githubusercontent.com/9at00/sunbird-plugins/main/external.json`
3. Install the ones you want. Installed this way, they update on their own.

## voice-replay

While you are in a voice channel it keeps the last 30 seconds in memory. Saving writes them as a WAV file to **Music → Voice Replays**. Nothing is written before that, and the sound is never sent anywhere. The plugin's settings change the length (10 seconds to 5 minutes), the shortcut, and whether your own voice is included.

- **It asks to run native code.** Sunbird gives plugins no way to reach sound, so a small library, [`native/`](native), does the recording. Its source is in [`src/voice-replay/native`](src/voice-replay/native), and the plugin only loads the exact file it was built for.
- **It records everything Discord plays**, streams and notification sounds included, and no other program.
- **Your voice comes from Windows' default communications microphone**, which can differ from the one picked in Discord. It is left out while you are muted.
- **Nobody in the channel is told.** Tell them yourself: recording people without their consent is illegal in many places.

Needs Windows 10 version 2004 or newer on a 64-bit (x86-64) computer.

## Test

`node test/sim.js` runs every JavaScript plugin against a fake Discord (Node.js 22.5 or newer).

For the `voice-replay` library, in `src/voice-replay/native`: `cargo test`, and `cargo run --example tone`, which records a quiet tone it plays itself.

## License

`voice-replay.wasm` contains Sunbird's plugin SDK, licensed under the [EUPL-1.2](LICENSE-EUPL-1.2.txt), with its source in the [Sunbird repository](https://github.com/sunbird-tools/sunbird/tree/main/crates/sdk).
