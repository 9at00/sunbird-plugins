//! Saves the last seconds of your voice channel. The recording is done by the
//! library in `native/`, since plugins cannot reach sound themselves.

use std::{
   cell::RefCell,
   collections::HashMap,
};

use exports::sunbird::plugin::ui_handler::Event;
use sunbird::plugin::{
   gateway::{
      Filter,
      Payload,
      Subscription,
      subscribe,
   },
   host::current_user,
   log::{
      Level,
      write,
   },
   native,
   settings,
   types::{
      Icon,
      Place,
   },
   ui::{
      Button,
      ButtonStyle,
      Component,
      Mounted,
      Node,
      UiError,
      mount,
      toast,
   },
};
use sunbird_sdk::Slot;

const LIBRARY: &str =
   "https://raw.githubusercontent.com/9at00/sunbird-plugins/main/native/voice_replay-0.1.0.dll";
const SHA256: &str = "0f36b6745c92c0a475ac13cdb662d74746e085c1f3ab9d2be7c2f52a5e552be8";
const SAVE: &str = "save";
const ICON: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 4V1L7 5.5 12 10V6.5a6.5 6.5 0 1 1-6.5 6.5H3a9 9 0 1 0 9-9zM12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>"#;

#[derive(sunbird_sdk::Settings)]
struct Options {
   #[setting(
      key = "seconds",
      title = "Seconds to keep",
      description = "How much of the past a save holds. Changing it starts over",
      default = 30.0,
      min = 10.0,
      max = 300.0,
      step = 5.0
   )]
   seconds:    f64,
   #[setting(
      key = "microphone",
      title = "Include my voice",
      description = "Records Windows' default communications microphone, never while you are \
                     muted in Discord",
      default = true
   )]
   microphone: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, sunbird_sdk::Tag)]
enum Hook {
   Ready,
   Voice,
   Button,
}

struct Shown {
   _mounted: Mounted,
   node:     Node,
}

#[derive(Default)]
struct State {
   hooks:    Vec<Subscription>,
   library:  Option<u32>,
   /// My accounts, with this client's session of each, since a phone in a call
   /// reports the same user.
   sessions: HashMap<u64, String>,
   /// The account in a voice channel here, while it is recorded.
   talking:  Option<u64>,
   muted:    bool,
   button:   Option<Shown>,
}

thread_local! {
   static STATE: RefCell<State> = RefCell::default();
}

fn button(recording: bool) -> Component {
   Component::Button(Button {
      label:    "Save voice replay".to_owned(),
      icon:     Some(Icon::Svg(ICON.to_owned())),
      style:    ButtonStyle::Icon,
      active:   recording,
      disabled: false,
   })
}

impl Shown {
   fn new() -> Result<Self, UiError> {
      let node = Node::create(Hook::Button.into(), &button(true))?;
      let mounted = mount(Slot::AccountActions.name(), &node)?;
      Ok(Self {
         _mounted: mounted,
         node,
      })
   }
}

impl State {
   fn ask(&self, name: &str, arg: &str) -> Result<String, String> {
      let library = self.library.ok_or("the recorder is not loaded")?;
      let reply = native::call(library, name, arg.as_bytes())?.unwrap_or_default();
      let reply = String::from_utf8_lossy(&reply).into_owned();
      match reply.strip_prefix("error: ") {
         Some(err) => Err(err.to_owned()),
         None => Ok(reply),
      }
   }

   fn tell(&self, name: &str, arg: &str) {
      if let Err(err) = self.ask(name, arg) {
         write(Level::Warn, &format!("{name}: {err}"));
      }
   }

   fn start(&self, options: &Options) {
      #[expect(
         clippy::cast_possible_truncation,
         clippy::cast_sign_loss,
         reason = "clamped to a few minutes"
      )]
      let seconds = options.seconds.clamp(10.0, 300.0) as u32;
      let (microphone, muted) = (u8::from(options.microphone), u8::from(self.muted));
      self.tell(
         "voice_replay_start",
         &format!("{seconds} {microphone} {muted}"),
      );
   }

   /// The button lights up while recording, and stays afterwards for a last
   /// save.
   fn draw(&mut self) {
      let recording = self.talking.is_some();
      if let Some(shown) = &self.button {
         let _ = shown.node.update(&button(recording));
      } else if recording {
         match Shown::new() {
            Ok(shown) => self.button = Some(shown),
            Err(err) => write(Level::Warn, &format!("no button: {}", err.name())),
         }
      }
   }

   /// My own voice state in this client.
   fn voice(&mut self, user: u64, joined: bool, muted: bool) {
      let muted_before = std::mem::replace(&mut self.muted, muted);
      match self.talking {
         None if joined => {
            self.talking = Some(user);
            self.start(&Options::load());
            self.draw();
         },
         Some(who) if who == user && !joined => {
            self.talking = None;
            self.tell("voice_replay_stop", "");
            self.draw();
         },
         Some(_) if muted != muted_before => {
            self.tell("voice_replay_mute", if muted { "1" } else { "0" });
         },
         _ => {},
      }
   }

   fn mine(&self, user: u64, session: Option<&str>) -> bool {
      match self.sessions.get(&user) {
         Some(here) => session.is_none_or(|session| session == here),
         // This plugin started after Discord connected.
         None => current_user() == Some(user),
      }
   }

   fn save(&self) {
      match self.ask("voice_replay_save", "") {
         Ok(saved) => {
            let seconds = saved.split('\n').next().unwrap_or_default();
            toast(&format!(
               "Saved the last {seconds} seconds to Music \u{2192} Voice Replays"
            ));
         },
         Err(err) => toast(&format!("Voice replay: {err}")),
      }
   }
}

struct VoiceReplay;

#[sunbird_sdk::plugin(
   platform: "windows",
   grants: [gateway, native],
   description: "Saves the last seconds of your voice channel to a file, with a button or a shortcut",
   version: "1.0.0",
   author: "9at & Claude",
   // The first with sliders on a settings page.
   min_sunbird: "2026.12.19.2012",
   tags: Hook,
   settings: Options,
)]
impl Plugin for VoiceReplay {
   async fn init() -> Result<(), String> {
      settings::define_shortcuts(&[settings::Shortcut {
         key:         SAVE.to_owned(),
         title:       "Save a replay".to_owned(),
         description: Some("Works while Discord is focused".to_owned()),
         default:     settings::Keys {
            key:   "r".to_owned(),
            ctrl:  false,
            shift: false,
            alt:   true,
         },
      }]);
      let all = Filter {
         channel: None,
         guild:   None,
         author:  None,
      };
      let hooks = vec![
         subscribe(Hook::Ready.into(), "READY", all)?,
         subscribe(Hook::Voice.into(), "VOICE_STATE_UPDATE", all)?,
      ];
      STATE.with_borrow_mut(|state| state.hooks = hooks);
      let library = native::load(LIBRARY.to_owned(), SHA256.to_owned()).await?;
      STATE.with_borrow_mut(|state| {
         state.library = Some(library);
         // Joined while it loaded.
         if state.talking.is_some() {
            state.start(&Options::load());
         }
      });
      Ok(())
   }

   async fn gateway_event(tag: Hook, payload: &Payload) {
      let json = payload.json();
      let text = |key: &str| json.get(key).and_then(|value| value.text());
      let flag = |key: &str| json.get(key).and_then(|value| value.boolean()) == Some(true);
      STATE.with_borrow_mut(|state| {
         match tag {
            Hook::Ready => {
               let user = json.get("user").and_then(|user| user.get("id")?.unsigned());
               if let (Some(user), Some(session)) = (user, text("session_id")) {
                  state.sessions.insert(user, session);
               }
            },
            Hook::Voice => {
               if let Some(user) = json.get("user_id").and_then(|id| id.unsigned())
                  && state.mine(user, text("session_id").as_deref())
               {
                  let joined = json.get("channel_id").is_some_and(|id| id.unsigned().is_some());
                  let muted = ["self_mute", "mute", "self_deaf", "deaf"].into_iter().any(flag);
                  state.voice(user, joined, muted);
               }
            },
            Hook::Button => {},
         }
      });
   }

   async fn ui_event(tag: Hook, event: Event, _place: Place) {
      if tag == Hook::Button && matches!(event, Event::Press) {
         STATE.with_borrow(State::save);
      }
   }

   async fn setting_pressed(key: String) {
      if key == SAVE {
         STATE.with_borrow(State::save);
      }
   }

   async fn setting_changed(_key: OptionsKey, options: Options) {
      STATE.with_borrow(|state| {
         if state.talking.is_some() {
            state.start(&options);
         }
      });
   }
}
