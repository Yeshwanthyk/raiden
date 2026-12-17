use crate::{State, bridge, media};
use rune::TextEdit;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    env, fs, io,
    path::{Path, PathBuf},
};
use url::Url;

/// Only a server origin can be selected. The bridge uses this exact origin for
/// Cloudflare Access, uploads, the session sockets and the web companion.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Server(String);

impl Server {
    pub fn parse(input: &str) -> Option<Self> {
        let input = input.trim();
        if input.is_empty()
            || input.contains(['@', '\\', '?', '#'])
            || input.chars().any(char::is_whitespace)
        {
            return None;
        }
        let (scheme, host) = input.split_once("://").unwrap_or(("https", input));
        let host = host.trim_end_matches('/');
        if host.is_empty() || host.contains('/') || host.ends_with(':') {
            return None;
        }
        let url = Url::parse(&format!("{scheme}://{host}")).ok()?;
        match (url.scheme(), url.host_str()?) {
            ("https", _) | ("http", "127.0.0.1") => Some(Self(url.origin().ascii_serialization())),
            _ => None,
        }
    }
    pub fn url(&self) -> &str {
        &self.0
    }
    pub fn host(&self) -> &str {
        self.0.split_once("://").unwrap().1
    }
    pub fn local(&self) -> bool {
        self.0.starts_with("http:")
    }
}

#[derive(Default)]
struct Drafts {
    threads: HashMap<String, TextEdit>,
    files: HashMap<String, Vec<media::Attachment>>,
    retries: HashMap<String, (Value, String)>,
    repo: TextEdit,
    captain: bool,
    model: Option<bridge::Model>,
}

#[derive(Default)]
pub struct Servers {
    pub choosing: bool,
    pub input: TextEdit,
    pub saved: Vec<Server>,
    pub active: Option<Server>,
    pub generation: u64,
    pub pending: bool,
    pub message: String,
    path: Option<PathBuf>,
    drafts: HashMap<Server, Drafts>,
}

#[derive(Deserialize)]
struct Suggestion {
    url: String,
}

impl Servers {
    pub fn load() -> Self {
        let dir = env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| env::home_dir().map(|home| home.join(".config")))
            .map(|base| base.join("raiden"));
        let config = env::var_os("RAIDEN_CONFIG")
            .map(PathBuf::from)
            .or_else(|| dir.as_ref().map(|dir| dir.join("config.json")));
        let suggestion = env::var("RAIDEN_URL")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let data = fs::read(config?).ok()?;
                Some(serde_json::from_slice::<Suggestion>(&data).ok()?.url)
            });
        Self::read(
            dir.map(|dir| dir.join("servers.json")),
            suggestion.as_deref(),
        )
    }

    pub(super) fn read(path: Option<PathBuf>, suggestion: Option<&str>) -> Self {
        let mut servers = Self {
            choosing: true,
            path,
            ..Default::default()
        };
        if let Some(path) = &servers.path {
            match Self::addresses(path) {
                Ok(saved) => servers.saved = saved,
                Err(_) => {
                    servers.message =
                        "Could not read servers.json. Connections will be temporary.".into();
                    servers.path = None;
                }
            }
        }
        if let Some(server) = suggestion.and_then(Server::parse)
            && !servers.saved.contains(&server)
        {
            servers.input = TextEdit::new(server.url());
        }
        servers
    }

    fn addresses(path: &Path) -> io::Result<Vec<Server>> {
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut saved = Vec::new();
        for url in serde_json::from_slice::<Vec<String>>(&bytes)? {
            if let Some(server) = Server::parse(&url)
                && !saved.contains(&server)
            {
                saved.push(server);
            }
        }
        Ok(saved)
    }

    fn edit(&mut self, change: impl Fn(&mut Vec<Server>)) -> io::Result<()> {
        change(&mut self.saved);
        let path = self.path.as_deref().ok_or(io::ErrorKind::NotFound)?;
        let dir = path.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(dir)?;
        // Merge only this change into the latest list if another window saved a server.
        let lock = fs::File::create(path.with_extension("lock"))?;
        lock.try_lock()?;
        let mut saved = Self::addresses(path)?;
        change(&mut saved);
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        let addresses: Vec<_> = saved.iter().map(Server::url).collect();
        serde_json::to_writer(&mut file, &addresses)?;
        file.persist(path)?;
        self.saved = saved;
        Ok(())
    }

    pub fn remember(&mut self) -> io::Result<()> {
        let Some(server) = &self.active else {
            return Ok(());
        };
        if self.saved.contains(server) {
            return Ok(());
        }
        let server = server.clone();
        self.edit(|saved| {
            if !saved.contains(&server) {
                saved.insert(0, server.clone());
            }
        })
    }

    pub fn forget(&mut self, server: &Server) {
        if self.active.as_ref() == Some(server) {
            return;
        }
        if self
            .edit(|saved| saved.retain(|entry| entry != server))
            .is_err()
        {
            self.message = "Could not update the saved servers on disk.".into();
        }
    }
}

impl State {
    pub fn choose_server(&mut self) {
        if self.sending.is_some() || self.logging_in {
            return;
        }
        self.menu = false;
        self.servers.choosing = true;
        self.servers.message.clear();
    }

    pub fn add_server(&mut self, _: &mut rune::Tx) {
        let Some(server) = Server::parse(&self.servers.input.text) else {
            self.servers.message = "Enter an HTTPS address or http://127.0.0.1 with a port.".into();
            return;
        };
        let login = !server.local();
        self.select_server(server, login);
    }

    pub fn select_server(&mut self, server: Server, login: bool) {
        if self.sending.is_some() || self.logging_in || self.servers.pending {
            return;
        }
        if self.servers.active.as_ref() == Some(&server) && self.connected {
            self.servers.choosing = false;
            if login {
                self.login();
            }
            return;
        }
        self.leave_server();
        self.host = server.host().to_string();
        self.local = server.local();
        self.servers.active = Some(server.clone());
        self.servers.pending = true;
        self.logging_in = login;
        if let Some(handle) = &self.handle {
            bridge::launch(handle.clone(), server, self.servers.generation);
        }
    }

    pub fn leave_server(&mut self) {
        if self.sending.is_some() {
            return;
        }
        let mut servers = std::mem::take(&mut self.servers);
        if let Some(active) = servers.active.take()
            && !servers.pending
        {
            self.drafts
                .insert(self.current.clone(), std::mem::take(&mut self.draft));
            servers.drafts.insert(
                active,
                Drafts {
                    threads: std::mem::take(&mut self.drafts),
                    files: std::mem::take(&mut self.files),
                    retries: std::mem::take(&mut self.retries),
                    repo: std::mem::take(&mut self.repo),
                    captain: self.captain,
                    model: self.model.take(),
                },
            );
        }
        servers.generation += 1;
        servers.choosing = true;
        servers.pending = false;
        servers.message.clear();
        // Dropping the sender closes the old bridge's stdin. Late updates are
        // rejected by generation, even when switching back to the same URL.
        *self = Self {
            servers,
            handle: self.handle.clone(),
            dark: self.dark,
            ..Default::default()
        };
    }

    pub fn server_ready(&mut self) {
        if !self.servers.pending {
            return;
        }
        self.servers.pending = false;
        self.servers.choosing = false;
        if std::env::var_os("RAIDEN_DESKTOP_WEB").is_some() {
            self.web("home");
        }
        self.servers.input.clear();
        if let Some(server) = &self.servers.active
            && let Some(drafts) = self.servers.drafts.remove(server)
        {
            self.drafts = drafts.threads;
            self.draft = self.drafts.remove("").unwrap_or_default();
            self.files = drafts.files;
            self.retries = drafts.retries;
            self.repo = drafts.repo;
            self.captain = drafts.captain;
            self.model = drafts.model;
        }
        if self.servers.remember().is_err() {
            self.error = "Connected, but could not save the server address.".into();
        }
    }

    pub fn connection_failed(&mut self, message: String) {
        if self.servers.pending {
            let server = self.servers.active.clone().unwrap();
            self.leave_server();
            self.servers.input = TextEdit::new(server.url());
            self.servers.message = message;
        } else {
            self.logging_in = false;
            self.error = message;
        }
    }
}
