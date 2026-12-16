use crate::{
    State,
    servers::Server,
    theme::{Theme, glyph, mascot},
    view::{action, button, grow, label, scroll},
};
use rune::{Cx, El, TextStyle, col, row, text_input};

pub fn view(s: &State, t: &Theme, cx: &mut Cx<State>) -> El {
    let servers = &s.servers;
    let page = col()
        .key("server-page")
        .w_full()
        .h_full()
        .center()
        .fill(t.bg);
    let mut panel = col()
        .key(if servers.pending {
            "connecting"
        } else {
            "chooser"
        })
        .w(436.)
        .gap(12.);
    if servers.pending {
        return page.child(
            panel
                .items_center()
                .child(mascot(cx))
                .child(label(
                    if s.logging_in {
                        "Finish sign-in in your browser"
                    } else {
                        "Connecting to Raiden…"
                    },
                    20.,
                    600.,
                    t.ink,
                ))
                .child(label(&s.host, 13., 400., t.muted).truncate())
                .child(button("cancel-connect", "Cancel", t).on_press(State::leave_server)),
        );
    }
    let title = if servers.active.is_some() {
        "Switch server"
    } else {
        "Connect to Raiden"
    };
    let mut heading = row()
        .w_full()
        .center_y()
        .child(label(title, 24., 650., t.ink))
        .child(grow());
    if servers.active.is_some() {
        heading = heading.child(
            button("back", "Cancel", t).on_press(|s: &mut State| s.servers.choosing = false),
        );
    }
    panel = panel.child(heading);
    if !servers.saved.is_empty() {
        let mut list = scroll("saved").gap(2.).px(4.).py(4.);
        for (index, saved) in servers.saved.iter().enumerate() {
            let current = servers.active.as_ref() == Some(saved);
            let target = saved.clone();
            let mut line = row()
                .key(saved.url().to_string())
                .w_full()
                .h(44.)
                .center_y()
                .child(
                    action(&format!("connect-{index}"), saved.url(), t)
                        .grow(1.)
                        .min_w(0.)
                        .h(42.)
                        .gap(10.)
                        .px(12.)
                        .child(glyph(
                            if saved.local() { "monitor" } else { "globe" },
                            16.,
                            t.muted,
                        ))
                        .child(
                            label(saved.host(), 14., 500., t.ink)
                                .grow(1.)
                                .min_w(0.)
                                .truncate(),
                        )
                        .child(glyph(
                            if current { "check" } else { "chevronRight" },
                            14.,
                            if current { t.done } else { t.quiet },
                        ))
                        .on_press(move |s: &mut State| s.select_server(target.clone(), false)),
                );
            if !current {
                let target = saved.clone();
                line = line.child(
                    action(&format!("forget-{index}"), "Forget server", t)
                        .size(34., 34.)
                        .child(glyph("x", 13., t.quiet))
                        .on_press(move |s: &mut State| s.servers.forget(&target)),
                );
            }
            list = list.child(line);
        }
        let height = (servers.saved.len().min(4) * 46 + 8) as f32;
        panel = panel.child(
            col()
                .key("saved-list")
                .w_full()
                .h(height)
                .fill(t.well)
                .border(1., t.border)
                .radius(16.)
                .child(list),
        );
    }
    let empty = servers.input.text.trim().is_empty();
    let local = Server::parse(&servers.input.text).is_some_and(|server| server.local());
    let title = if local {
        "Connect"
    } else {
        "Sign in with Cloudflare"
    };
    panel = panel
        .child(label("Server address", 13., 550., t.muted).mt(6.))
        .child(
            row()
                .w_full()
                .h(44.)
                .px(14.)
                .gap(10.)
                .center_y()
                .radius(12.)
                .fill(t.well)
                .border(1., t.border)
                .child(glyph(if local { "monitor" } else { "globe" }, 16., t.muted))
                .child(
                    text_input(&servers.input, TextStyle::new(14., 400.).lh(20.))
                        .key("address")
                        .label("Server address")
                        .single_line()
                        .h(42.)
                        .py(11.)
                        .grow(1.)
                        .min_w(0.)
                        .placeholder("https://raiden.example.com", t.quiet)
                        .color(t.ink)
                        .on_edit(|s: &mut State| &mut s.servers.input)
                        .on_submit(State::add_server),
                ),
        );
    if !servers.message.is_empty() {
        panel = panel.child(
            label(&servers.message, 13., 450., t.danger)
                .key("server-error")
                .w_full()
                .wrap_anywhere(),
        );
    }
    panel = panel.child(
        action("connect", title, t)
            .w_full()
            .h(42.)
            .radius(12.)
            .gap(8.)
            .disabled(empty)
            .fill(if empty { t.selected } else { t.accent })
            .child(label(
                title,
                14.,
                600.,
                if empty { t.muted } else { t.on_accent },
            ))
            .on_press(State::add_server),
    );
    if servers.active.is_some() {
        panel = panel.child(
            button("disconnect", "Disconnect", t)
                .w_full()
                .on_press(State::leave_server),
        );
    }
    page.child(panel)
}
