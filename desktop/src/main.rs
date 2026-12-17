#![forbid(unsafe_code)]

mod bridge;
mod chooser;
mod markdown;
mod media;
mod scenes;
mod servers;
mod sidebar;
mod theme;
mod view;
mod web;

use bridge::{Event, Item, Model, Sidebar};
use rune::{App, AppSpec, TextEdit, Tx};
use serde_json::{Value, json};
use std::{collections::HashMap, sync::mpsc::Sender};

#[derive(Default)]
struct State {
    servers: servers::Servers,
    out: Option<Sender<Value>>,
    handle: Option<rune::AppHandle<State>>,
    site: Option<web::Site>,
    files: HashMap<String, Vec<media::Attachment>>,
    list: Sidebar,
    feed: Vec<bridge::FeedCard>,
    feed_error: String,
    feed_loaded: bool,
    feed_busy: bool,
    connected: bool,
    host: String,
    local: bool,
    logging_in: bool,
    error: String,
    current: String,
    desk: bool,
    chat: Option<bridge::Chat>,
    open_tool: Option<String>,
    recent_chats: std::collections::VecDeque<bridge::Chat>,
    drafts: HashMap<String, TextEdit>,
    draft: TextEdit,
    repo: TextEdit,
    captain: bool,
    models: Vec<Model>,
    model: Option<Model>,
    picker: bool,
    sending: Option<(String, String)>,
    retries: HashMap<String, (Value, String)>,
    collapsed: bool,
    menu: bool,
    dark: Option<bool>,
    searching: bool,
    boxes_open: bool,
    box_query: TextEdit,
    search: TextEdit,
    folds: std::collections::HashSet<String>,
    expanded: std::collections::HashSet<String>,
}

impl State {
    fn web(&mut self, route: &str) {
        self.request(json!({"op":"web","route":route,"id":self.current}));
    }
    fn web_card(&mut self, id: &str) {
        self.request(json!({"op":"web","route":"desk","id":self.current,"item":id}));
    }
    fn full(&mut self) {
        let route = if self.desk {
            "desk"
        } else if self.current.is_empty() {
            "new"
        } else {
            "chat"
        };
        self.web(route);
    }
    fn has_files(&self) -> bool {
        self.files
            .get(&self.current)
            .is_some_and(|files| !files.is_empty())
    }
    fn selected(&self) -> Option<&Item> {
        self.list
            .items
            .iter()
            .chain(&self.list.crew)
            .chain(&self.list.asks)
            .find(|item| item.id == self.current)
    }
    fn request(&mut self, command: Value) {
        if let Some(out) = &self.out
            && out.send(command).is_err()
        {
            self.disconnected();
        }
    }
    fn review_feed(&mut self, id: String, version: i64, action: &str) {
        if self.feed_busy {
            return;
        }
        self.feed_busy = true;
        self.feed_error.clear();
        self.request(json!({"op":"review","id":id,"version":version,"action":action}));
    }
    fn feed_refresh(&mut self) {
        self.feed_busy = false;
        self.request(json!({"op":"feed"}));
    }
    fn disconnected(&mut self) {
        self.sending = None;
        self.feed_busy = false;
        self.connected = false;
        self.connection_failed("Client stopped. Reconnect to your server.".into());
    }
    fn login(&mut self) {
        if self.logging_in || self.local {
            return;
        }
        self.error.clear();
        self.recent_chats.clear();
        self.logging_in = true;
        self.request(json!({"op":"login"}));
        if !self.current.is_empty() {
            self.request(json!({"op":"open","id":self.current}));
        }
    }
    fn refresh(&mut self) {
        self.error.clear();
        self.feed_busy = false;
        self.connected = false;
        self.models.clear();
        self.request(json!({"op":"refresh"}));
        if !self.current.is_empty() {
            self.request(json!({"op":"open","id":self.current}));
        }
    }
    // Cached text is for display only. Controls wait for the new live snapshot.
    fn visible_chat(&self) -> Option<&bridge::Chat> {
        self.chat
            .as_ref()
            .or_else(|| self.recent_chats.iter().find(|c| c.id == self.current))
    }
    fn navigate(&mut self, id: String, desk: bool) {
        self.picker = false;
        self.desk = desk;
        self.menu = false;
        self.searching = false;
        self.boxes_open = false;
        if self.current == id {
            return;
        }
        self.drafts
            .insert(self.current.clone(), std::mem::take(&mut self.draft));
        self.draft = self.drafts.remove(&id).unwrap_or_default();
        if let Some(chat) = self.chat.take()
            && !chat.busy
            && chat.failure.is_empty()
            && chat.stream.is_empty()
            && chat
                .lines
                .iter()
                .map(bridge::Line::text_bytes)
                .sum::<usize>()
                <= 1_000_000
        {
            self.recent_chats.push_front(chat);
            self.recent_chats.truncate(6);
        }
        self.open_tool = None;
        self.current = id;
        self.request(json!({"op":"open","id":self.current}));
    }
    fn apply(&mut self, event: Event, tx: &mut Tx) {
        match event {
            Event::Web { url } => {
                self.site = Some(web::Site::new(url));
                tx.wake_after(std::time::Duration::ZERO);
            }
            Event::Host { name, local } => {
                self.host = name;
                self.local = local;
            }
            Event::Sidebar(list) => {
                self.logging_in = false;
                self.server_ready();
                self.recent_chats.retain(|chat| {
                    list.items
                        .iter()
                        .chain(&list.crew)
                        .any(|row| row.id == chat.id)
                });
                self.list = list;
                self.connected = true;
            }
            Event::Models { models } => self.models = models,
            Event::Feed(feed) => {
                self.feed = feed.cards;
                self.feed_error = feed.error;
                self.feed_loaded = true;
                self.feed_busy = false;
            }
            Event::Chat(chat) => {
                if chat.id == self.current {
                    if self.chat.is_none() {
                        tx.scroll_to_bottom("messages");
                    }
                    self.recent_chats.retain(|c| c.id != chat.id);
                    self.chat = Some(chat);
                }
            }
            Event::Problem { message } => {
                self.connection_failed(message);
            }
            Event::Rejected { message } => {
                self.error = message;
                self.sending = None;
            }
            Event::Sent { id } => {
                let Some((from, body)) = self.sending.take() else {
                    return;
                };
                self.retries.remove(&from);
                self.files.remove(&from);
                if self.current == from {
                    if self.draft.text == body {
                        self.draft.clear();
                    }
                    if !self.desk {
                        self.navigate(id, false);
                        tx.scroll_to_bottom("messages");
                    }
                } else if self
                    .drafts
                    .get(&from)
                    .is_some_and(|draft| draft.text == body)
                {
                    self.drafts.remove(&from);
                }
            }
        }
    }
    fn can_send(&self) -> bool {
        self.connected
            && self.sending.is_none()
            && (!self.draft.text.trim().is_empty()
                || (!self.current.is_empty() && self.has_files()))
            && (self.current.is_empty() || self.chat.is_some())
    }
    fn send(&mut self, call: Option<&str>) {
        if !self.can_send() || (call.is_some() && self.draft.text.trim().is_empty()) {
            return;
        }
        let repo = self.repo.text.trim();
        let files: Vec<_> = self
            .files
            .get(&self.current)
            .into_iter()
            .flatten()
            .map(|file| &file.path)
            .collect();
        let mut command = json!({"op":"send","files":files,"id":self.current,"text":self.draft.text,
            "repo":(!repo.is_empty()).then_some(repo),"captain":self.captain,"model":self.model,
            "call":call});
        let key = self
            .retries
            .get(&self.current)
            .filter(|(previous, _)| previous == &command)
            .map(|(_, key)| key.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        self.retries
            .insert(self.current.clone(), (command.clone(), key.clone()));
        command["key"] = key.into();
        self.error.clear();
        self.sending = Some((self.current.clone(), self.draft.text.clone()));

        self.request(command);
    }
}

fn main() {
    let app = App::new(AppSpec::<State> {
        poll: Some(web::mount),
        min_size: Some((680., 540.)),
        scenes: &[
            ("servers", scenes::servers),
            ("home", scenes::home),
            ("chat", scenes::chat),
            ("activity", scenes::activity),
            ("markdown", scenes::markdown),
            ("image", scenes::image),
            ("desk", scenes::desk),
        ],
        ..AppSpec::new("Raiden", (1100., 790.), State::default, view::view)
    });
    // Match the web client’s -webkit-font-smoothing: antialiased.
    let app = app
        .font_smoothing(rune::FontSmoothing::Off)
        .chrome(rune::Chrome {
            full_size_content: false,
            ..rune::Chrome::DEFAULT
        });
    if std::env::args().skip(1).any(|arg| arg.starts_with("--")) {
        app.run();
        return;
    }
    let handle = app.handle();
    app.on_ready(move |_| {
        let main = handle.clone();
        handle.update(move |s, _| {
            s.handle = Some(main);
            s.servers = servers::Servers::load();
        });
    })
    .run();
}

#[cfg(test)]
mod tests;
