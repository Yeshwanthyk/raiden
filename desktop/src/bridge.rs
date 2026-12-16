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
    pub items: Vec<Item>,
    pub recent: Vec<Item>,
    pub crew: Vec<Item>,
    pub asks: Vec<Item>,
}
#[derive(Deserialize, Serialize, Clone)]
pub struct Model {
    pub provider: String,
    pub model: String,
}
#[derive(Deserialize)]
pub struct Line {
    pub role: String,
    pub text: String,
    pub failed: bool,
    pub files: Vec<String>,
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
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    Web { url: String },
    Host { name: String, local: bool },
    Sidebar(Sidebar),
    Chat(Chat),
    Models { models: Vec<Model> },
    Problem { message: String },
    Rejected { message: String },
    Sent { id: String },
}

pub fn launch(handle: AppHandle<State>) {
    thread::spawn(move || {
        let child = Command::new("node")
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
            .args([
                "--experimental-strip-types",
                "--no-warnings",
                "cli/desktop.ts",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn();
        let Ok(mut child) = child else {
            handle.update(|s, _| {
                s.error = "Could not launch Node. Start Raiden with pnpm desktop.".into()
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
        let main = handle.clone();
        handle.update(move |s, _| {
            s.out = Some(send);
            s.handle = Some(main);
            if std::env::var_os("RAIDEN_DESKTOP_WEB").is_some() {
                s.web("home");
            }
            s.refresh();
        });
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let event = serde_json::from_str::<Event>(&line);
            handle.update(move |s, tx| match event {
                Ok(event) => s.apply(event, tx),
                Err(_) => s.error = "Unexpected response from the Raiden client.".into(),
            });
        }
        handle.update(|s, _| s.disconnected());
        let _ = child.wait();
    });
}
