use super::State;
use rune::AppHandle;
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
};

#[derive(Deserialize, Default, Clone)]
pub struct Item {
    pub id: String,
    pub title: String,
    pub repo: String,
    pub status: String,
    pub slot: String,
    pub tone: String,
    pub avatar: Option<String>,
    pub summary: String,
    pub age: String,
    pub question: String,
    pub call: Option<String>,
    pub parent: Option<String>,
}
#[derive(Deserialize, Default)]
pub struct Sidebar {
    pub boxes: Vec<BoxRow>,
    pub items: Vec<Item>,
    pub recent: Vec<Item>,
    pub crew: Vec<Item>,
    pub asks: Vec<Item>,
}
#[derive(Deserialize)]
pub struct BoxRow {
    pub id: String,
    pub name: String,
    pub repo: String,
    pub shared: usize,
    #[serde(default)]
    pub projects: Vec<String>,
}
#[derive(Deserialize, Serialize, Clone)]
pub struct Model {
    pub provider: String,
    pub model: String,
}
#[derive(Deserialize)]
pub struct Line {
    pub id: i64,
    pub rendered: Option<String>,
    pub role: String,
    pub text: String,
    pub tool: Option<Tool>,
    pub files: Vec<String>,
}
#[derive(Deserialize, Default)]
pub struct Tool {
    pub call: String,
    pub verb: String,
    pub target: String,
    pub command: bool,
    pub running: bool,
    pub failure: String,
    pub tail: String,
    pub detail: String,
    pub clipped: bool,
}
impl Line {
    pub fn text_bytes(&self) -> usize {
        self.text.len()
            + self.rendered.as_ref().map_or(0, String::len)
            + self.tool.as_ref().map_or(0, |tool| {
                tool.call.len()
                    + tool.target.len()
                    + tool.verb.len()
                    + tool.failure.len()
                    + tool.tail.len()
                    + tool.detail.len()
            })
    }
}
#[derive(Deserialize, Default)]
pub struct Chat {
    pub id: String,
    pub busy: bool,
    pub failure: String,
    pub stream: String,
    pub lines: Vec<Line>,
    pub model: String,
}
#[derive(Deserialize, Default, Clone)]
pub struct FeedCard {
    pub id: String,
    pub version: i64,
    pub title: String,
    pub body: String,
    pub action: bool,
    pub age: String,
}
#[derive(Deserialize, Default)]
pub struct Feed {
    pub cards: Vec<FeedCard>,
    pub error: String,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    Web { url: String },
    Host { name: String, local: bool },
    Sidebar(Sidebar),
    Chat(Chat),
    Feed(Feed),
    Models { models: Vec<Model> },
    Problem { message: String },
    Rejected { message: String },
    Sent { id: String },
}

pub fn resources() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let bin = exe.parent()?;
    (bin.ends_with("Contents/MacOS")).then(|| bin.parent().unwrap().join("Resources"))
}

fn client() -> Command {
    if let Some(resources) = resources() {
        let bin = resources.with_file_name("MacOS");
        let mut command = Command::new(bin.join("node"));
        command
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", bin.display()),
            )
            .current_dir(&resources)
            .arg(resources.join("desktop.mjs"));
        return command;
    }
    let mut command = Command::new("node");
    command
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
        .args([
            "--experimental-strip-types",
            "--no-warnings",
            "cli/desktop.ts",
        ]);
    command
}

pub fn launch(handle: AppHandle<State>, server: crate::servers::Server, generation: u64) {
    thread::spawn(move || {
        let child = client()
            .env("RAIDEN_URL", server.url())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn();
        let Ok(mut child) = child else {
            handle.update(move |s, _| {
                if s.servers.generation == generation {
                    s.connection_failed(
                        "Could not start the Raiden client. Check your installation.".into(),
                    );
                }
            });
            return;
        };
        let mut input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let (send, receive) = mpsc::channel();
        thread::spawn(move || {
            for command in receive {
                if writeln!(input, "{command}").is_err() {
                    break;
                }
            }
        });

        handle.update(move |s, _| {
            if s.servers.generation != generation {
                return;
            }
            s.out = Some(send);
            if s.logging_in {
                s.request(serde_json::json!({"op":"login"}));
            } else {
                s.refresh();
            }
        });
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let event = serde_json::from_str::<Event>(&line);
            handle.update(move |s, tx| deliver(s, tx, generation, event));
        }
        handle.update(move |s, _| {
            if s.servers.generation == generation {
                s.disconnected();
            }
        });
        let _ = child.wait();
    });
}

pub fn deliver(
    s: &mut State,
    tx: &mut rune::Tx,
    generation: u64,
    event: serde_json::Result<Event>,
) {
    if s.servers.generation != generation {
        return;
    }
    match event {
        Ok(event) => s.apply(event, tx),
        Err(_) => s.connection_failed("Unexpected response from the Raiden client.".into()),
    }
}
