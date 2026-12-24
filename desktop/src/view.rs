use crate::{
    State,
    sidebar::{session, sidebar},
    theme::{Theme, avatar, glyph, mascot, palette},
};
use rune::{
    Color, Cx, El, ScrollSpec, TextStyle, Transition, Tx, col, el, row, text, text_input,
    tok::motion,
};

pub fn sans(size: f32, weight: f32, height: f32) -> TextStyle {
    TextStyle::new(size, weight)
        .family(rune::Family::Named(
            "System Font, SF Pro Text, Helvetica Neue",
        ))
        .lh(height)
}

pub fn label(s: impl Into<String>, px: f32, weight: f32, color: Color) -> El {
    text(s.into())
        .font(sans(px, weight, (px * 1.4).round()))
        .color(color)
}
pub fn grow() -> El {
    el().grow(1.)
}
pub fn action(key: &str, name: &str, t: &Theme) -> El {
    row()
        .key(key.to_owned())
        .label(name.to_owned())
        .role("button")
        .focusable(true)
        .radius(9.)
        .center()
        .hover_fill(t.hover)
        .press_fill(t.selected)
        .press_scale(0.97)
        .motion(motion::SNAPPY)
}
pub fn button(key: &str, name: &str, t: &Theme) -> El {
    action(key, name, t)
        .h(30.)
        .px(10.)
        .child(label(name, 12., 500., t.muted))
}
pub fn appear(panel: El) -> El {
    panel.transition(Transition::offset(0., 6.).combined(Transition::opacity()))
}
pub fn scroll(key: &str) -> El {
    col()
        .key(key.to_owned())
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .scroll(ScrollSpec {
            stick_bottom: key == "messages",
        })
        .scroll_edge_fade(10.)
}
fn picker(s: &State, t: &Theme) -> El {
    let mut choices = scroll("models").px(4.);
    for model in &s.models {
        let choice = model.clone();
        let name = format!("{}   ·   {}", model.provider, model.model);
        choices = choices.child(
            button(&name, &name, t)
                .w_full()
                .on_press(move |s: &mut State| {
                    if s.current.is_empty() {
                        s.model = Some(choice.clone());
                    } else {
                        s.request(serde_json::json!({"op":"model","id":s.current,"model":choice}));
                    }
                    s.picker = false;
                }),
        );
    }
    if s.current.is_empty() {
        choices = choices.child(button("default", "Use server default", t).on_press(
            |s: &mut State| {
                s.model = None;
                s.picker = false;
            },
        ));
    }
    appear(
        col()
            .key("picker")
            .w_full()
            .h(174.)
            .py(6.)
            .radius(16.)
            .fill(t.surface)
            .border(1., t.border)
            .child(choices),
    )
}
fn composer(s: &State, t: &Theme, width: f32) -> El {
    let new = s.current.is_empty();
    let hint = if new {
        "Ask raiden to build, fix or explain… or paste a GitHub link"
    } else {
        "Reply"
    };
    let mut panel = col().w_full().gap(6.);
    if s.picker {
        panel = panel.child(picker(s, t));
    }
    let input = text_input(&s.draft, sans(16., 400., 23.))
        .key("composer")
        .label(hint)
        .w_full()
        .h(if new { 74. } else { 40. })
        .px(10.)
        .pt(8.)
        .placeholder(hint, t.muted)
        .color(t.ink)
        .on_edit(|s: &mut State| &mut s.draft)
        .on_input_paste(crate::media::paste)
        .on_submit(|s: &mut State, _: &mut Tx| s.send(None));
    let mut card = col()
        .w_full()
        .radius(22.)
        .fill(t.well)
        .shadow(5., 15., t.shadow)
        .padding(10.)
        .gap(4.)
        .on_drop_files(crate::media::dropped);
    if s.has_files() {
        card = card.child(crate::media::strip(s, t));
    }
    card = card.child(input);
    let clip = action("attach", "Attach images or videos", t)
        .size(30., 30.)
        .disabled(s.sending.is_some())
        .child(glyph("paperclip", 16., t.muted))
        .on_press(crate::media::pick);
    let mut controls = row().w_full().center_y().gap(6.);
    if new {
        let repo = text_input(&s.repo, sans(12., 400., 16.))
            .key("repository")
            .label("GitHub owner/repo")
            .placeholder("No project", t.muted)
            .single_line()
            .color(t.ink)
            .h(28.)
            .py(6.)
            .w(93.)
            .px(2.)
            .on_edit(|s: &mut State| &mut s.repo);
        let mut mode = row().radius(14.).padding(2.).border(1., t.border).child(
            el().key("mode-thumb")
                .absolute(if s.captain { 62. } else { 2. }, 2.)
                .size(if s.captain { 64. } else { 60. }, 24.)
                .radius(12.)
                .fill(t.selected)
                .motion(motion::SNAPPY),
        );
        for (name, captain) in [("Thread", false), ("Captain", true)] {
            mode = mode.child(
                button(name, name, t)
                    .h(24.)
                    .w(if captain { 64. } else { 60. })
                    .radius(12.)
                    .on_press(move |s: &mut State| s.captain = captain),
            );
        }
        let options = row()
            .gap(12.)
            .center_y()
            .child(
                row()
                    .gap(4.)
                    .px(8.)
                    .center_y()
                    .fill(t.selected)
                    .radius(14.)
                    .child(glyph("chat", 14., t.muted))
                    .child(repo)
                    .child(glyph("chevronDown", 12., t.muted)),
            )
            .child(clip)
            .child(mode);
        if width < 620. {
            card = card.child(options);
        } else {
            controls = controls.child(options);
        }
    } else {
        controls = controls.child(clip);
    }
    let model = if new {
        s.model.as_ref().map(|m| m.model.as_str())
    } else {
        s.chat.as_ref().map(|c| c.model.as_str())
    }
    .filter(|id| !id.is_empty())
    .unwrap_or("Server default");
    controls = controls.child(grow()).child(
        action("model", "Choose model", t)
            .h(30.)
            .px(8.)
            .max_w(240.)
            .shrink()
            .min_w(0.)
            .disabled(s.models.is_empty())
            .gap(5.)
            .child(glyph("sparkles", 14., t.muted))
            .child(label(model, 13., 500., t.muted).truncate())
            .child(glyph("chevronDown", 12., t.muted))
            .on_press(|s: &mut State| s.picker = !s.picker),
    );
    let stop = s.chat.as_ref().is_some_and(|c| c.busy) && s.draft.text.is_empty() && !s.has_files();
    let active = stop || s.can_send();
    if let Some(call) = s.selected().and_then(|item| item.call.clone()) {
        let thread = s.current.clone();
        controls = controls.child(
            button("answer", "Answer", t)
                .fill(t.raised)
                .disabled(!s.can_send() || s.draft.text.trim().is_empty())
                .on_press(move |s: &mut State| {
                    if s.current == thread {
                        s.send(Some(&call));
                    }
                }),
        );
    }
    let send = action("send", if stop { "Stop" } else { "Send" }, t)
        .size(36., 36.)
        .radius(18.)
        .disabled(!active)
        .fill(if active { t.accent } else { t.raised })
        .hover_scale(1.05)
        .press_scale(0.9)
        .child(glyph(
            if stop {
                "stop"
            } else if s.sending.is_some() {
                "more"
            } else {
                "arrowUp"
            },
            16.,
            if active { t.on_accent } else { t.quiet },
        ))
        .on_press(move |s: &mut State| {
            if stop {
                s.request(serde_json::json!({"op":"stop","id":s.current}));
            } else {
                s.send(None);
            }
        });
    panel.child(
        col()
            .w_full()
            .padding(6.)
            .radius(28.)
            .fill(t.tray)
            .shadow(10., 25., t.shadow)
            .child(card.child(controls.child(send))),
    )
}
fn home(s: &State, t: &Theme, cx: &mut Cx<State>, width: f32) -> El {
    let mut content = col()
        .w_full()
        .max_w(640.)
        .pt((cx.window_size().1 * 0.15 - 10.).max(12.))
        .child(mascot(cx))
        .child(composer(s, t, width));
    if s.connected && s.models.is_empty() && s.local {
        content = content.child(
            action("configure", "Connect a model", t)
                .h(54.)
                .child(label(
                    "Connect a model in Settings to start.",
                    12.5,
                    500.,
                    t.link,
                ))
                .on_press(|s: &mut State| s.web("settings")),
        );
    }
    if s.connected && s.list.items.is_empty() {
        let detail = if s.local {
            "Run locally with Ollama or connect Amazon Bedrock, ChatGPT, Anthropic or OpenCode Go."
        } else {
            "Choose model providers and manage skills."
        };
        content = content.child(
            action("setup", "Configure models and skills", t)
                .w_full()
                .padding(14.)
                .gap(12.)
                .fill(t.surface)
                .border(1., t.border)
                .child(
                    el().size(32., 32.)
                        .radius(8.)
                        .center()
                        .fill(t.raised)
                        .child(glyph("settings", 16., t.muted)),
                )
                .child(
                    col()
                        .grow(1.)
                        .min_w(0.)
                        .child(label("Configure models and skills", 13., 550., t.ink))
                        .child(label(detail, 12.5, 400., t.quiet).wrap_anywhere().w_full()),
                )
                .child(glyph("chevronRight", 16., t.quiet))
                .on_press(|s: &mut State| s.web("settings")),
        );
    }
    if !s.list.recent.is_empty() {
        content = content.child(col().pt(40.).pb(5.).pl(5.).child(label(
            "Pick up where you left off",
            12.,
            500.,
            t.quiet,
        )));
        for item in &s.list.recent {
            content = content.child(session(s, item, t, "recent"));
        }
    }
    scroll("start")
        .items_center()
        .px(18.)
        .child(crate::theme::field(width, cx.window_size().1, t))
        .child(appear(content.key("home-content")))
}
fn review_card(card: &crate::bridge::FeedCard, busy: bool, t: &Theme) -> El {
    let id = card.id.clone();
    let card_id = card.id.clone();
    let version = card.version;
    let open_label = if card.action {
        "Edit & confirm"
    } else {
        "Open in Desk"
    };
    col()
        .key(format!("card-{}", card.id))
        .w_full()
        .padding(18.)
        .gap(8.)
        .radius(16.)
        .border(1., t.border)
        .fill(t.surface)
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.)
                .child(
                    label(&card.title, 15., 550., t.ink)
                        .grow(1.)
                        .min_w(0.)
                        .wrap_anywhere(),
                )
                .child(label(&card.age, 11.5, 400., t.quiet)),
        )
        .child(
            label(&card.body, 14., 400., t.muted)
                .w_full()
                .wrap_anywhere(),
        )
        .child(
            row()
                .w_full()
                .gap(6.)
                .center_y()
                .child(
                    button(&format!("snooze-{}", card.id), "Snooze", t)
                        .disabled(busy)
                        .on_press({
                            let id = id.clone();
                            move |s: &mut State| s.review_feed(id.clone(), version, "later")
                        }),
                )
                .child(
                    button(&format!("done-{}", card.id), "Done", t)
                        .disabled(busy)
                        .fill(t.raised)
                        .on_press({
                            let id = id.clone();
                            move |s: &mut State| s.review_feed(id.clone(), version, "done")
                        }),
                )
                .child(grow())
                .child(
                    button(&format!("open-{}", card.id), open_label, t)
                        .on_press(move |s: &mut State| s.web_card(&card_id)),
                ),
        )
}
fn desk(s: &State, t: &Theme) -> El {
    let caught_up = s.connected
        && s.feed_loaded
        && s.feed_error.is_empty()
        && s.list.asks.is_empty()
        && s.feed.is_empty();
    let mut queue = col()
        .key("questions")
        .max_w(628.)
        .w_full()
        .gap(12.)
        .pt(68.)
        .child(label("Desk", 24., 600., t.ink));
    if !s.feed_error.is_empty() {
        queue = queue.child(
            col()
                .key("feed-error")
                .w_full()
                .padding(14.)
                .gap(8.)
                .radius(16.)
                .border(1., t.border)
                .fill(t.raised)
                .child(
                    row()
                        .w_full()
                        .gap(8.)
                        .center_y()
                        .child(glyph("alert", 16., t.danger))
                        .child(
                            label(&s.feed_error, 13., 500., t.danger)
                                .grow(1.)
                                .min_w(0.)
                                .wrap_anywhere(),
                        ),
                )
                .child(
                    row()
                        .w_full()
                        .gap(6.)
                        .center_y()
                        .child(
                            button("feed-retry", "Retry", t)
                                .fill(t.surface)
                                .disabled(s.feed_busy)
                                .on_press(State::feed_refresh),
                        )
                        .child(
                            button("feed-web", "Open web Desk", t)
                                .fill(t.surface)
                                .on_press(State::full),
                        ),
                ),
        );
    }
    if caught_up {
        queue = queue.child(label("You’re all caught up.", 14., 400., t.quiet).key("desk-empty"));
    } else {
        queue = queue.child(label("Waiting on you", 14., 500., t.muted));
        if s.list.asks.is_empty() && s.connected {
            queue = queue.child(label("No open questions", 14., 400., t.quiet));
        }
        for item in &s.list.asks {
            let id = item.id.clone();
            queue = queue.child(
                action(&id, &item.question, t)
                    .w_full()
                    .padding(18.)
                    .radius(16.)
                    .border(1., t.border)
                    .fill(t.surface)
                    .child(
                        col()
                            .w_full()
                            .gap(6.)
                            .child(label(&item.title, 13., 500., t.muted))
                            .child(
                                label(&item.question, 16., 400., t.ink)
                                    .w_full()
                                    .wrap_anywhere(),
                            ),
                    )
                    .on_press(move |s: &mut State| s.navigate(id.clone(), false)),
            );
        }
        queue = queue.child(label("Pending reviews", 14., 500., t.muted));
        if s.connected && !s.feed_loaded && s.feed_error.is_empty() {
            queue = queue.child(label("Loading reviews…", 14., 400., t.quiet));
        }
        if s.feed_loaded && s.feed.is_empty() && s.connected && s.feed_error.is_empty() {
            queue = queue.child(label("No pending reviews", 14., 400., t.quiet));
        }
        for card in &s.feed {
            queue = queue.child(review_card(card, s.feed_busy, t));
        }
    }
    scroll("desk-list")
        .px(16.)
        .items_center()
        .child(appear(queue))
}
fn activity(tool: &crate::bridge::Tool, index: usize, s: &State, t: &Theme) -> El {
    let call = if tool.call.is_empty() {
        format!("unnamed-{index}")
    } else {
        tool.call.clone()
    };
    let open = s.open_tool.as_ref() == Some(&call);
    let failed = !tool.failure.is_empty();
    let color = if failed {
        t.danger
    } else if tool.running {
        t.working
    } else {
        t.quiet
    };

    let mut target = label(&tool.target, 13., 400., t.muted)
        .grow(1.)
        .min_w(0.)
        .truncate();
    if tool.command {
        target = target.font(crate::markdown::mono(12.5, 18.));
    }
    let mut line = if tool.detail.is_empty() {
        row().center_y()
    } else {
        let action_name = if open { "Hide details" } else { "Show details" };
        action(
            &format!("tool-{call}"),
            &format!(
                "{action_name}: {} {} {}",
                tool.verb, tool.target, tool.failure
            ),
            t,
        )
        .on_press(move |s: &mut State| s.open_tool = (!open).then(|| call.clone()))
    }
    .w_full()
    .h(30.)
    .px(8.)
    .gap(8.)
    .child(
        el().size(6., 6.)
            .radius(3.)
            .fill(if failed || tool.running {
                color
            } else {
                t.border
            }),
    )
    .child(label(&tool.verb, 13., 500., color))
    .child(target);
    if failed {
        line = line.child(label(&tool.failure, 12., 500., t.danger));
    }
    if !tool.detail.is_empty() {
        line = line.child(glyph(
            if open { "chevronDown" } else { "chevronRight" },
            12.,
            t.quiet,
        ));
    }
    let mut block = col().w_full().child(line);
    if open && !tool.detail.is_empty() {
        let mut detail = col()
            .w_full()
            .padding(12.)
            .gap(6.)
            .radius(10.)
            .fill(t.raised)
            .child(
                text(tool.detail.clone())
                    .font(crate::markdown::mono(12., 18.))
                    .color(t.ink)
                    .w_full()
                    .wrap_anywhere()
                    .selectable(true),
            );
        if tool.clipped {
            detail = detail.child(
                button(
                    &format!("full-tool-{}", tool.call),
                    "View full output in web app",
                    t,
                )
                .on_press(State::full),
            );
        }
        block = block.child(detail);
    } else if !tool.tail.is_empty() {
        block = block.child(
            label(&tool.tail, 12., 400., color)
                .font(crate::markdown::mono(12., 18.))
                .w_full()
                .pl(22.)
                .pb(5.)
                .truncate(),
        );
    }
    block
}

fn chat(s: &State, t: &Theme, width: f32, dark: bool) -> El {
    // Rail, column gutters and transcript padding leave this much room for prose.
    let content_width = ((width - 64. - 32.).min(704.) - 40.).max(1.);
    let mut header = row()
        .h(38.)
        .max_w(460.)
        .px(12.)
        .center_y()
        .gap(8.)
        .radius(19.)
        .border(1., t.border)
        .fill(t.surface)
        .shadow(3., 10., t.shadow);
    if let Some(item) = s.selected() {
        if let Some(pic) = &item.avatar {
            header = header.child(avatar(pic, 28.));
        }
        header = header.child(label(&item.title, 14., 600., t.ink).truncate_fade());
    } else {
        header = header.child(label("Thread", 14., 600., t.ink));
    }
    let mut body = col()
        .key(format!("chat-{}", s.current))
        .gap(28.)
        .w_full()
        .pt(9.)
        .pb(34.)
        .px(20.);
    if let Some(chat) = s.visible_chat() {
        let mut lines = chat.lines.iter().enumerate().peekable();
        while let Some((n, line)) = lines.next() {
            if let Some(tool) = &line.tool {
                let mut work = col().w_full().gap(2.).child(activity(tool, n, s, t));
                while let Some((index, next)) = lines
                    .peek()
                    .and_then(|(i, l)| l.tool.as_ref().map(|tool| (*i, tool)))
                {
                    work = work.child(activity(next, index, s, t));
                    lines.next();
                }
                body = body.child(work);
                continue;
            }
            for (k, file) in line.files.iter().enumerate() {
                body = body.child(button(&format!("file-{n}-{k}"), file, t).on_press(State::full));
            }
            if line.text.is_empty() {
                continue;
            }
            body = body.child(match line.role.as_str() {
                "user" => row().w_full().justify_end().child(
                    text(line.text.clone())
                        .font(sans(15., 400., 24.))
                        .color(t.ink)
                        .wrap_anywhere()
                        .selectable(true)
                        .max_w((content_width * 0.85).min(576.))
                        .px(15.)
                        .py(9.)
                        .radius(20.)
                        .fill(t.bubble),
                ),
                "assistant" => {
                    let key = format!("answer-{}", line.id);
                    rune::memo(
                        key.clone(),
                        (&line.text, &line.rendered, content_width.to_bits(), dark),
                        || {
                            crate::markdown::answer(
                                key,
                                &line.text,
                                line.rendered.as_deref(),
                                content_width,
                                dark,
                                false,
                            )
                        },
                    )
                }
                _ => label(&line.text, 13., 400., t.quiet)
                    .w_full()
                    .wrap_anywhere()
                    .selectable(true),
            });
        }
        if !chat.stream.is_empty() {
            body = body.child(crate::markdown::answer(
                format!("stream-{}", chat.id),
                &chat.stream,
                None,
                content_width,
                dark,
                true,
            ));
        }
        if chat.busy {
            body = body.child(label("Working…", 13., 500., t.working));
        }
        if !chat.failure.is_empty() {
            body = body.child(
                label(&chat.failure, 14., 400., t.danger)
                    .w_full()
                    .wrap_anywhere(),
            );
        }
    } else {
        body = body.child(label("Opening conversation…", 14., 400., t.quiet));
    }
    let mut panel = col()
        .w_full()
        .max_w(704.)
        .h_full()
        .items_center()
        .pt(11.)
        .pb(20.)
        .gap(10.)
        .child(header)
        .child(scroll("messages").child(appear(body)));
    if let Some(item) = s.selected().filter(|item| !item.question.is_empty()) {
        panel = panel.child(
            label(&item.question, 14., 500., t.ink)
                .w_full()
                .wrap_anywhere()
                .padding(12.)
                .radius(14.)
                .fill(t.raised),
        );
    }
    let rail = col()
        .w(64.)
        .pt(12.)
        .items_center()
        .gap(10.)
        .child(
            action("full-chat", "Open full web app", t)
                .size(44., 44.)
                .radius(22.)
                .fill(t.surface)
                .border(1., t.border)
                .shadow(3., 10., t.shadow)
                .child(glyph("more", 16., t.ink))
                .on_press(State::full),
        )
        .child(
            action("new-chat", "New session", t)
                .size(44., 44.)
                .radius(22.)
                .fill(t.surface)
                .border(1., t.border)
                .shadow(3., 10., t.shadow)
                .child(glyph("plus", 16., t.ink))
                .on_press(|s: &mut State| s.navigate(String::new(), false)),
        );
    row()
        .grow(1.)
        .min_h(0.)
        .w_full()
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .h_full()
                .items_center()
                .px(16.)
                .child(panel.child(composer(s, t, width - 64.))),
        )
        .child(rail)
}
pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    let dark = s.dark.unwrap_or(cx.system_dark());
    let t = palette(dark);
    if let Some(site) = &s.site {
        return site.view(t, &s.host);
    }
    if s.servers.choosing {
        return crate::chooser::view(s, t, cx);
    }
    let mut page = row().w_full().h_full().fill(t.bg);
    let mut width = cx.window_size().0;
    let mut main = col().grow(1.).min_w(0.).h_full();
    if !s.collapsed {
        page = page
            .child(sidebar(s, t, dark))
            .child(el().w(1.).h_full().fill(t.border));
        width -= t.sidebar;
    } else {
        main = main.child(
            button("expand", "Show sidebar", t).on_press(|s: &mut State| s.collapsed = false),
        );
    }
    if s.logging_in {
        main = main.child(
            label(
                "Finish Cloudflare sign-in in your browser…",
                13.,
                500.,
                t.muted,
            )
            .padding(16.),
        );
    } else if !s.error.is_empty() {
        main = main.child(
            row()
                .w_full()
                .padding(12.)
                .gap(8.)
                .center_y()
                .child(
                    label(&s.error, 13., 500., t.danger)
                        .grow(1.)
                        .min_w(0.)
                        .wrap_anywhere(),
                )
                .child(if !s.local && !s.connected && !s.host.is_empty() {
                    button("sign-in", "Sign in to Cloudflare", t).on_press(State::login)
                } else {
                    el()
                })
                .child(button("retry", "Refresh", t).on_press(State::refresh)),
        );
    } else if !s.connected {
        main = main.child(label("Connecting to Raiden…", 13., 500., t.quiet).padding(16.));
    }
    page.child(main.child(if s.desk {
        desk(s, t)
    } else if s.current.is_empty() {
        home(s, t, cx, width)
    } else {
        chat(s, t, width, dark)
    }))
}
