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
fn desk_reply_targets_its_question() {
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
    tap(&mut app, "send");
    let command = recv.try_recv().unwrap();
    assert_eq!(command["call"], "launch");
    assert_eq!(command["id"], "thread");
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
