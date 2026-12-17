use super::*;
use rune::{ClipboardContent, ClipboardImage, Env, Runtime};
use std::sync::mpsc;

fn render(scene: fn(&mut State)) -> Runtime<State> {
    let mut state = State::default();
    scene(&mut state);
    let mut app = Runtime::new(
        state,
        view::view,
        (1100., 790.),
        Env {
            system_dark: true,
            scale: 1.,
        },
    );
    app.frame(0.);
    app
}
fn tap(app: &mut Runtime<State>, key: &str) {
    let (x, y) = app.find(key).unwrap_or_else(|| panic!("No {key}"));
    app.pointer_down(x, y);
    app.pointer_up(x, y);
    app.frame(1. / 60.);
}
fn settle(app: &mut Runtime<State>) {
    for _ in 0..60 {
        app.frame(1. / 60.);
    }
}

#[test]
fn single_line_inputs_center_empty_and_typed_text() {
    let mut app = render(scenes::home);
    for (key, neighbor, value) in [
        ("repository", "attach", "owner/repo"),
        ("query", "close-search", "plan"),
    ] {
        if key == "query" {
            tap(&mut app, "search");
        }
        tap(&mut app, key);
        for text in ["", value] {
            if !text.is_empty() {
                app.paste(text);
            }
            settle(&mut app);
            let [_, top, _, height] = app.input_caret(key).unwrap();
            let offset = top + height / 2. - app.find(neighbor).unwrap().1;
            assert!(offset.abs() <= 1., "{key} '{text}' offset {offset}");
        }
    }
}

#[test]
fn mode_thumb_moves_and_lands_on_captain() {
    let mut app = render(scenes::home);
    let x = |app: &Runtime<State>| app.presented("mode-thumb").unwrap().0[0];
    let before = x(&app);
    tap(&mut app, "Captain");
    for _ in 0..3 {
        app.frame(1. / 60.);
    }
    let mid = x(&app);
    settle(&mut app);
    assert!(app.state.captain);
    assert!(before < mid && mid < x(&app), "{before} {mid} {}", x(&app));
    assert!((x(&app) - before - 60.).abs() < 1.);
}

#[test]
fn pasted_image_and_text_stay_with_their_draft() {
    let mut app = render(scenes::home);
    app.update(|s, _| s.draft.clear());
    tap(&mut app, "composer");
    let png =
        ClipboardImage::from_png(include_bytes!("../../public/icon-192.png").as_slice()).unwrap();
    app.paste_content(ClipboardContent::new("").with_image(png));
    app.paste("Please check this");
    settle(&mut app);
    assert!(app.state.has_files());
    let file = app.state.files[""][0].path.clone();
    assert!(file.exists());
    let draft = app.state.draft.text.clone();
    assert_eq!(draft, "Please check this");
    tap(&mut app, "sidebar-thread");
    assert!(!app.state.has_files());
    assert_eq!(app.state.current, "thread");
    assert_eq!(app.state.draft.text, "");
    tap(&mut app, "new");
    settle(&mut app);
    assert_eq!(app.state.draft.text, draft);
    tap(&mut app, "remove-0");
    assert!(!app.state.has_files());
    assert!(!file.exists());
}

#[test]
fn send_retries_keep_the_same_key_and_late_results_do_not_navigate() {
    let mut app = render(scenes::image);
    let (send, recv) = mpsc::channel();
    app.state.out = Some(send);
    tap(&mut app, "send");
    let first = recv.try_recv().unwrap();
    assert_eq!(first["files"].as_array().unwrap().len(), 1);
    app.update(|s, tx| {
        s.apply(
            Event::Rejected {
                message: "Disconnected".into(),
            },
            tx,
        )
    });
    settle(&mut app);
    tap(&mut app, "send");
    assert_eq!(recv.try_recv().unwrap(), first);
    tap(&mut app, "sidebar-captain");
    app.update(|s, tx| {
        s.draft.insert("New message");
        s.apply(Event::Sent { id: "other".into() }, tx);
        s.apply(
            Event::Chat(bridge::Chat {
                id: "other".into(),
                ..Default::default()
            }),
            tx,
        );
    });
    assert!(app.state.chat.is_none());
    assert_eq!(app.state.current, "captain");
    assert_eq!(app.state.draft.text, "New message");
    assert!(app.state.files.is_empty());
}

#[test]
fn send_and_return_are_messages_even_with_a_question_open() {
    for enter in [false, true] {
        let (mut app, recv) = desk_chat();
        if enter {
            tap(&mut app, "composer");
            assert!(app.state.draft.focused);
            app.key(rune::KeyEvent {
                key: rune::Key::Enter,
                mods: Default::default(),
            });
            settle(&mut app);
        } else {
            tap(&mut app, "send");
        }
        let command = recv.try_recv().unwrap();
        assert_eq!(command["id"], "thread");
        assert_eq!(command["call"], Value::Null);
    }
}

fn desk_chat() -> (Runtime<State>, mpsc::Receiver<Value>) {
    let mut app = render(scenes::desk);
    tap(&mut app, "thread");
    assert_eq!(app.state.current, "thread");
    let (send, recv) = mpsc::channel();
    app.state.out = Some(send);
    app.update(|s, tx| {
        s.apply(
            Event::Chat(bridge::Chat {
                id: "thread".into(),
                ..Default::default()
            }),
            tx,
        );
        s.draft.insert("Include the checklist");
    });
    settle(&mut app);
    (app, recv)
}

#[test]
fn only_answer_resolves_the_desk_question() {
    let (mut app, recv) = desk_chat();
    tap(&mut app, "answer");
    let command = recv.try_recv().unwrap();
    assert_eq!(command["call"], "launch");
    assert_eq!(command["id"], "thread");
}

#[test]
fn desk_shows_questions_and_pending_reviews_with_safe_actions() {
    let mut app = render(scenes::desk);
    assert!(app.find("thread").is_some());
    assert!(app.find("card-card-1").is_some());
    let (send, recv) = mpsc::channel();
    app.state.out = Some(send);
    tap(&mut app, "snooze-card-1");
    assert_eq!(
        recv.try_recv().unwrap(),
        json!({"op":"review","id":"card-1","version":3,"action":"later"})
    );
    assert!(app.state.feed_busy);
    settle(&mut app);
    tap(&mut app, "done-card-1");
    assert!(recv.try_recv().is_err());
    app.update(|s, tx| {
        s.apply(
            Event::Feed(bridge::Feed {
                cards: vec![],
                error: String::new(),
            }),
            tx,
        )
    });
    settle(&mut app);
    assert!(!app.state.feed_busy);
    assert!(app.find("done-card-1").is_none());
    assert!(app.find("thread").is_some());
}

#[test]
fn desk_reviews_can_finish_and_open_the_exact_card_in_web() {
    let mut app = render(scenes::desk);
    let (send, recv) = mpsc::channel();
    app.state.out = Some(send);
    tap(&mut app, "done-card-1");
    assert_eq!(
        recv.try_recv().unwrap(),
        json!({"op":"review","id":"card-1","version":3,"action":"done"})
    );
    tap(&mut app, "open-card-1");
    assert_eq!(
        recv.try_recv().unwrap(),
        json!({"op":"web","route":"desk","id":"","item":"card-1"})
    );
}

#[test]
fn desk_reports_review_failures_and_offers_retry_and_empty_state() {
    let mut app = render(scenes::desk);
    let (send, recv) = mpsc::channel();
    app.state.out = Some(send);
    app.update(|s, tx| {
        s.list.asks.clear();
        s.apply(
            Event::Feed(bridge::Feed {
                cards: vec![],
                error: "This card changed. Refresh before acting.".into(),
            }),
            tx,
        );
    });
    settle(&mut app);
    assert!(app.find("feed-error").is_some());
    assert!(app.find("desk-empty").is_none());
    tap(&mut app, "feed-retry");
    assert_eq!(recv.try_recv().unwrap(), json!({"op":"feed"}));
    app.update(|s, tx| {
        s.apply(
            Event::Feed(bridge::Feed {
                cards: vec![],
                error: String::new(),
            }),
            tx,
        )
    });
    settle(&mut app);
    assert!(app.find("feed-retry").is_none());
    assert!(app.find("desk-empty").is_some());
}

#[test]
fn sidebar_folds_search_theme_and_navigation_are_interactive() {
    let mut app = render(scenes::home);
    tap(&mut app, "fold-No project");
    settle(&mut app);
    assert!(app.find("sidebar-thread").is_none());
    tap(&mut app, "search");
    app.paste("fixture");
    settle(&mut app);
    assert!(app.find("search-thread").is_none());
    assert!(app.find("search-legacy").is_some());
    tap(&mut app, "more");
    settle(&mut app);
    tap(&mut app, "menu-sun");
    assert_eq!(app.state.dark, Some(false));
    tap(&mut app, "desk");
    assert!(app.state.desk);
}

#[test]
fn cloudflare_login_is_separate_from_provider_settings() {
    let mut app = render(scenes::home);
    let (send, recv) = mpsc::channel();
    app.state.out = Some(send);
    tap(&mut app, "more");
    settle(&mut app);
    tap(&mut app, "login");
    assert_eq!(recv.try_recv().unwrap(), json!({"op":"login"}));
    app.update(|s, tx| {
        s.apply(
            Event::Host {
                name: "127.0.0.1".into(),
                local: true,
            },
            tx,
        )
    });
    tap(&mut app, "settings");
    assert_eq!(recv.try_recv().unwrap()["route"], "settings");
    tap(&mut app, "more");
    settle(&mut app);
    assert!(app.find("login").is_none());
}

#[test]
fn server_picker_requires_a_choice_and_validates_origins() {
    use servers::Server;
    for input in [
        "",
        "ftp://files.com",
        "http://remote.example",
        "https://name:secret@server.example",
        "raiden.example/?key=secret",
        "example.com/path",
        "host#oops",
        "//host",
        "https://",
    ] {
        assert_eq!(Server::parse(input), None, "{input}");
    }
    let url = Server::parse(" Raiden.Example:443/ ").unwrap();
    assert_eq!(url.url(), "https://raiden.example");
    let mut app = render(scenes::servers);
    assert!(!app.state.connected);
    assert!(app.state.servers.active.is_none());
    tap(&mut app, "address");
    app.paste("raiden.example");
    settle(&mut app);
    tap(&mut app, "connect");
    assert!(app.state.logging_in);
    assert_eq!(app.state.servers.active.as_ref(), Some(&url));
    tap(&mut app, "cancel-connect");
    assert!(app.state.servers.active.is_none());
    tap(&mut app, "connect-1");
    assert_eq!(app.state.host, "127.0.0.1:5173");
    assert!(app.state.local);
    assert!(!app.state.logging_in);
}

#[test]
fn servers_persist_only_after_connect_and_can_be_forgotten() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("servers.json");
    let load = || servers::Servers::read(Some(file.clone()), Some("https://work.example"));
    let mut app = render(|_| {});
    app.update(|s, _| s.servers = load());
    settle(&mut app);
    assert_eq!(app.state.servers.input.text, "https://work.example");
    assert!(app.state.servers.active.is_none());
    tap(&mut app, "connect");
    assert!(!file.exists());
    app.update(|s, tx| s.apply(Event::Sidebar(Sidebar::default()), tx));
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        r#"["https://work.example"]"#
    );
    app.update(|s, _| s.servers = load());
    settle(&mut app);
    assert_eq!(app.state.servers.input.text, "");
    tap(&mut app, "forget-0");
    assert!(load().saved.is_empty());
}

#[test]
fn switching_servers_isolates_drafts_and_rejects_late_events() {
    let mut app = render(scenes::servers);
    tap(&mut app, "connect-0");
    let old = app.state.servers.generation;
    app.update(|s, tx| {
        s.apply(Event::Sidebar(Sidebar::default()), tx);
        scenes::image(s);
        s.navigate("thread".into(), false);
        s.draft.insert("First server draft");
    });
    settle(&mut app);
    tap(&mut app, "servers");
    tap(&mut app, "connect-1");
    app.update(|s, tx| {
        s.apply(Event::Sidebar(Sidebar::default()), tx);
        s.navigate("thread".into(), false);
        bridge::deliver(
            s,
            tx,
            old,
            Ok(Event::Chat(bridge::Chat {
                id: "thread".into(),
                ..Default::default()
            })),
        );
        bridge::deliver(
            s,
            tx,
            old,
            Ok(Event::Web {
                url: "https://raiden.example.com".into(),
            }),
        );
        bridge::deliver(
            s,
            tx,
            old,
            Ok(Event::Problem {
                message: "old error".into(),
            }),
        );
    });
    assert!(app.state.chat.is_none() && app.state.site.is_none());
    assert!(app.state.error.is_empty());
    assert!(app.state.list.items.is_empty() && app.state.models.is_empty());
    assert!(app.state.draft.text.is_empty() && app.state.files.is_empty());
    app.state.draft.insert("Second server draft");
    settle(&mut app);
    tap(&mut app, "servers");
    tap(&mut app, "connect-0");
    app.update(|s, tx| {
        s.apply(
            Event::Problem {
                message: "Sign in again".into(),
            },
            tx,
        )
    });
    settle(&mut app);
    assert_eq!(app.state.servers.message, "Sign in again");
    assert!(app.state.servers.choosing && !app.state.connected);
    tap(&mut app, "connect");
    app.update(|s, tx| s.apply(Event::Sidebar(Sidebar::default()), tx));
    assert!(app.state.has_files());
    app.state.navigate("thread".into(), false);
    assert_eq!(app.state.draft.text, "First server draft");
    app.state.sending = Some(("thread".into(), "sending".into()));
    app.state.choose_server();
    assert!(!app.state.servers.choosing);
}

#[test]
fn separate_windows_merge_saved_servers_without_restoring_forgotten_ones() {
    let dir = tempfile::tempdir().unwrap();
    let load = || servers::Servers::read(Some(dir.path().join("servers.json")), None);
    let mut a = load();
    let mut b = load();
    let one = servers::Server::parse("one.example").unwrap();
    let two = servers::Server::parse("two.example").unwrap();
    a.active = Some(one.clone());
    a.remember().unwrap();
    b.active = Some(two.clone());
    b.remember().unwrap();
    assert_eq!(load().saved, [two.clone(), one.clone()]);
    b.forget(&one);
    let three = servers::Server::parse("three.example").unwrap();
    a.active = Some(three.clone());
    a.remember().unwrap();
    assert_eq!(load().saved, [three, two]);
}

#[test]
fn markdown_links_and_copy_controls_use_source_text() {
    let mut app = render(scenes::markdown);
    settle(&mut app);
    let markdown = app.state.chat.as_ref().unwrap().lines[1].text.clone();
    tap(&mut app, "copy-code-answer-2-0");
    let copied = app.take_copy_request().unwrap();
    assert_eq!(
        copied.content().text().trim_end(),
        "const ready = clients.every(client => client.connected);\nconsole.log(ready);"
    );
    tap(&mut app, "copy-answer-2");
    assert_eq!(app.take_copy_request().unwrap().content().text(), markdown);
    tap(&mut app, "https://example.com");
    assert_eq!(app.take_url_requests(), ["https://example.com"]);
}

#[test]
fn only_assistant_web_links_are_interactive_including_during_streaming() {
    let mut app = render(scenes::chat);
    app.update(|s, _| {
        let chat = s.chat.as_mut().unwrap();
        chat.lines[0].text = "[literal](https://owner.example)".into();
        chat.lines[1].text = "[file](file:///tmp/test) [unsafe](javascript:alert) [credentials](https://user:password@example.com)".into();
        chat.stream = "[Docs](https://docs.example)\n\n```rs\nlet x = 1;".into();
    });
    settle(&mut app);
    for url in [
        "https://owner.example",
        "file:///tmp/test",
        "javascript:alert",
        "https://user:password@example.com",
    ] {
        assert!(app.find(url).is_none(), "{url}");
    }
    assert!(app.find("copy-stream-captain").is_none());
    tap(&mut app, "https://docs.example");
    assert_eq!(app.take_url_requests(), ["https://docs.example"]);
    app.update(|s, _| {
        let chat = s.chat.as_mut().unwrap();
        chat.lines[1].text = format!("{}\n```", std::mem::take(&mut chat.stream));
    });
    settle(&mut app);
    tap(&mut app, "copy-code-answer-2-0");
    assert_eq!(
        app.take_copy_request().unwrap().content().text().trim_end(),
        "let x = 1;"
    );
}

#[test]
fn formatted_patch_and_original_answer_copy_independently() {
    let mut app = render(scenes::chat);
    let patch = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-before\n+after";
    app.update(|s, _| {
        let line = &mut s.chat.as_mut().unwrap().lines[1];
        line.text = format!("Changes\n\n{patch}");
        line.rendered = Some(format!("Changes\n\n```diff\n{patch}\n```"));
    });
    settle(&mut app);
    tap(&mut app, "copy-answer-2");
    assert_eq!(
        app.take_copy_request().unwrap().content().text(),
        format!("Changes\n\n{patch}")
    );
    tap(&mut app, "copy-diff-answer-2-0");
    assert_eq!(
        app.take_copy_request().unwrap().content().text().trim_end(),
        patch
    );
}

#[test]
#[ignore = "release timing probe: run with --ignored --nocapture"]
fn switch_large_chats() {
    let mut app = render(scenes::home);
    let mut samples = Vec::new();
    for i in 0..12 {
        let id = if i % 2 == 0 { "captain" } else { "thread" };
        let chat = bridge::Chat {
            id: id.into(),
            lines: (0..200).map(|n| bridge::Line {
                id: n,
                role: if n % 2 == 0 { "user" } else { "assistant" }.into(),
                text: format!("{id} pass {n}\n\n**Notes**\n\n- Review the schedule\n- Verify the reply\n\n```ts\nconst active = sessions.get(id)\n```"),
                files: vec![], rendered: None, tool: None
            }).collect(),
            ..Default::default()
        };
        let start = std::time::Instant::now();
        app.update(|s, tx| {
            s.navigate(id.into(), false);
            s.apply(Event::Chat(chat), tx);
        });
        app.frame(1. / 60.);
        let elapsed = start.elapsed();
        let loaded = app.state.chat.as_ref().unwrap();
        assert_eq!(loaded.id, id);
        assert_eq!(loaded.lines.len(), 200);
        assert!(app.find("full-chat").is_some());
        if i >= 3 {
            samples.push(elapsed);
        }
    }
    samples.sort();
    println!(
        "200-line Rune switches excluding transport, 9 samples, 0 errors: {samples:?}, median {:?}",
        samples[4]
    );
}

#[test]
fn recent_chats_are_read_only_bounded_and_server_local() {
    let mut app = render(scenes::home);
    for i in 0..8 {
        let id = format!("thread-{i}");
        app.state.navigate(id.clone(), false);
        app.update(|s, tx| {
            s.apply(
                Event::Chat(bridge::Chat {
                    id,
                    ..Default::default()
                }),
                tx,
            )
        });
    }
    app.state.navigate("thread-6".into(), false);
    assert_eq!(app.state.recent_chats.len(), 6);
    assert_eq!(app.state.visible_chat().unwrap().id, "thread-6");
    app.state.draft.insert("test");
    assert!(!app.state.can_send());
    app.state.navigate("thread-0".into(), false);
    assert!(app.state.visible_chat().is_none());
    app.state.leave_server();
    assert!(app.state.recent_chats.is_empty());
}

#[test]
fn boxes_target_the_selected_box_and_keep_creation_separate() {
    let mut app = render(scenes::activity);
    let (send, recv) = mpsc::channel();
    app.state.out = Some(send);
    assert!(app.find("box-box_web").is_none());
    tap(&mut app, "boxes");
    app.update(|s, _| s.box_query.insert("paper"));
    settle(&mut app);
    assert!(app.find("box-box_docs").is_some());
    assert!(app.find("box-box_web").is_none());
    tap(&mut app, "close-boxes");
    tap(&mut app, "boxes");
    tap(&mut app, "box-box_web");
    assert_eq!(
        recv.try_recv().unwrap(),
        json!({"op":"web","route":"box","id":"box_web"})
    );
    tap(&mut app, "new-box");
    assert_eq!(recv.try_recv().unwrap()["route"], "newBox");
    app.update(|s, tx| s.apply(Event::Sidebar(Sidebar::default()), tx));
    settle(&mut app);
    assert!(app.find("box-box_web").is_none());
}

#[test]
fn tool_rows_in_one_message_toggle_by_call_and_reset_when_switching_chats() {
    let mut app = render(scenes::activity);
    tap(&mut app, "tool-test");
    assert_eq!(app.state.open_tool.as_deref(), Some("test"));
    tap(&mut app, "tool-test");
    assert!(app.state.open_tool.is_none());
    tap(&mut app, "tool-read");
    app.update(|s, _| s.navigate("other".into(), false));
    assert!(app.state.open_tool.is_none());
    assert_eq!(app.state.recent_chats.len(), 1);
}
