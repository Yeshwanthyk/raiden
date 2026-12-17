use super::{
    State,
    bridge::{Chat, Item, Line, Model},
};

pub fn home(s: &mut State) {
    let captain = Item {
        id: "captain".into(),
        title: "Captain".into(),
        avatar: Some("witch".into()),
        summary: "Answer: Write a short project plan for next week".into(),
        repo: "No project".into(),
        status: "ready".into(),
        age: "now".into(),
        slot: "now".into(),
        ..Default::default()
    };
    let session = Item {
        id: "thread".into(),
        title: "Write a short project plan for next week".into(),
        repo: "No project".into(),
        status: "ready".into(),
        age: "now".into(),
        slot: "now".into(),
        ..Default::default()
    };
    let legacy = Item {
        id: "legacy".into(),
        title: "Fixture legacy".into(),
        repo: "desk-fixture".into(),
        status: "error".into(),
        age: "2972w".into(),
        slot: "Not started".into(),
        tone: "failed".into(),
        ..Default::default()
    };
    s.connected = true;
    s.models = vec![Model {
        provider: "anthropic".into(),
        model: "claude-haiku-4-5".into(),
    }];
    s.model = Some(s.models[0].clone());
    s.draft = rune::TextEdit::new(&session.title);
    s.list.recent = vec![session.clone(), captain.clone(), legacy.clone()];
    s.list.items = vec![captain, session, legacy];
}
pub fn chat(s: &mut State) {
    home(s);
    s.navigate("captain".into(), false);
    let prompt = s.list.items.remove(1).title;
    s.chat = Some(Chat {
        id: "captain".into(),
        model: "claude-haiku-4-5".into(),
        lines: vec![
            Line {
                id: 1,
                rendered: None,
                role: "user".into(),
                text: prompt,
                tool: None,
                files: Vec::new(),
            },
            Line {
                id: 2,
                rendered: None,
                role: "assistant".into(),
                text: s.list.items[0].summary.clone(),
                tool: None,
                files: Vec::new(),
            },
        ],
        ..Default::default()
    });
}
pub fn desk(s: &mut State) {
    home(s);
    s.list.items[1].question = "Should the plan include the launch checklist?".into();
    s.list.items[1].call = Some("launch".into());
    s.list.items[1].status = "waiting".into();
    s.list.asks = vec![s.list.items[1].clone()];
    s.feed = vec![super::bridge::FeedCard {
        id: "card-1".into(),
        version: 3,
        title: "Deployment needs approval".into(),
        body: "The nightly check found a change ready to apply.".into(),
        action: true,
        age: "4m".into(),
    }];
    s.feed_loaded = true;
    s.desk = true;
}

pub fn image(s: &mut State) {
    home(s);
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/avatars/captain-owl.png");
    super::media::attach(s, path, None);
}

pub fn servers(s: &mut State) {
    s.servers.choosing = true;
    s.servers.saved = ["https://raiden.example.com", "http://127.0.0.1:5173"]
        .into_iter()
        .map(|url| crate::servers::Server::parse(url).unwrap())
        .collect();
}

pub fn markdown(s: &mut State) {
    chat(s);
    let chat = s.chat.as_mut().unwrap();
    chat.lines[0].text = "Can you summarize the rollout?".into();
    chat.lines[1].text = r#"## Rollout plan

The **desktop client** now shares the `session` protocol with [Raiden web](https://example.com).

- Check the sidebar and **composer** at narrow widths.
- Keep unsent drafts on their original server.

| Client | Connection |
| --- | --- |
| Rune | Cloudflare Access |
| Web | Browser session |

```ts
const ready = clients.every(client => client.connected);
console.log(ready);
```"#
        .into();
}

pub fn activity(s: &mut State) {
    use super::bridge::{BoxRow, Tool};
    chat(s);
    s.list.items[0].summary = "Checking the inbox layout".into();
    s.list.items[1].title = "Keyboard behavior".into();
    s.list.items[1].repo = "acme/beacon".into();
    s.list.items[1].slot = "now".into();
    s.list.items[1].tone = "working".into();
    s.list.items[1].status = "running".into();
    s.list.boxes = vec![
        BoxRow {
            id: "box_docs".into(),
            name: "docs".into(),
            repo: "acme/beacon".into(),
            shared: 2,
            projects: vec!["acme/paper".into(), "acme/app".into()],
        },
        BoxRow {
            id: "box_web".into(),
            name: "web-preview".into(),
            repo: "acme/beacon".into(),
            shared: 0,
            projects: vec![],
        },
    ];
    let chat = s.chat.as_mut().unwrap();
    chat.lines[0].text = "Check the inbox layout before we roll it out.".into();
    chat.lines[1].text = "The layout passes. I’ll check the keyboard behavior next.".into();
    chat.lines.splice(
        1..1,
        [
            Tool {
                call: "read".into(),
                verb: "Read".into(),
                target: "src/ui/inbox.tsx".into(),
                detail: "export const Inbox = () => <Desk />;".into(),
                ..Default::default()
            },
            Tool {
                call: "test".into(),
                verb: "Ran".into(),
                target: "pnpm test inbox".into(),
                command: true,
                failure: "exit 1".into(),
                tail: "Expected Reply to stay visible".into(),
                detail: "pnpm test inbox\nExpected Reply to stay visible".into(),
                ..Default::default()
            },
            Tool {
                call: "edit".into(),
                verb: "Edited".into(),
                target: "src/ui/inbox.tsx".into(),
                detail: "-  padding: 24px;\n+  padding: 12px;".into(),
                ..Default::default()
            },
            Tool {
                call: "retry".into(),
                verb: "Ran".into(),
                target: "pnpm test inbox".into(),
                command: true,
                detail: "pnpm test inbox\n✓ 12 tests passed in 238 ms".into(),
                ..Default::default()
            },
        ]
        .into_iter()
        .map(|tool| Line {
            id: 10,
            role: "tool".into(),
            text: String::new(),
            rendered: None,
            tool: Some(tool),
            files: vec![],
        }),
    );
    s.open_tool = Some("retry".into());
}
