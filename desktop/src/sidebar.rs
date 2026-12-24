use crate::{
    State,
    bridge::Item,
    theme::{Theme, avatar, glyph},
    view::{action, appear, button, grow, label, sans, scroll},
};
use rune::{Color, El, Tx, col, el, row, text_input, tok::motion};

fn tone(item: &Item, t: &Theme) -> Color {
    match item.tone.as_str() {
        "failed" => t.danger,
        "waiting" => t.accent,
        "done" => t.done,
        "working" => t.working,
        _ => t.quiet,
    }
}
pub fn session(s: &State, item: &Item, t: &Theme, place: &str) -> El {
    let id = item.id.clone();
    let selected = s.current == id;
    let recent = place == "recent";
    let mut line = action(&format!("{place}-{id}"), &item.title, t)
        .w_full()
        .px(8.)
        .gap(8.)
        .fill(if selected {
            t.selected
        } else {
            Color::TRANSPARENT
        })
        .on_press(move |s: &mut State| s.navigate(id.clone(), false));
    if let Some(pic) = &item.avatar {
        if place == "sidebar" {
            return line
                .py(7.)
                .gap(11.)
                .items_start()
                .radius(14.)
                .child(avatar(pic, 38.))
                .child(
                    col()
                        .grow(1.)
                        .min_w(0.)
                        .child(
                            row()
                                .w_full()
                                .center_y()
                                .child(
                                    label(&item.title, 13., 550., t.ink)
                                        .min_w(0.)
                                        .grow(1.)
                                        .truncate(),
                                )
                                .child(label(&item.age, 11.5, 400., t.quiet)),
                        )
                        .child(
                            label(&item.summary, 12.5, 400., t.quiet)
                                .wrap_anywhere()
                                .w_full(),
                        ),
                );
        }
        line = line.child(el().w(16.)).child(avatar(pic, 24.));
    } else {
        let color = match item.tone.as_str() {
            "failed" | "waiting" => tone(item, t),
            _ if item.status == "running_turn" || item.tone == "working" => t.working,
            _ => t.done,
        };
        line = line.child(
            el().size(16., 16.)
                .center()
                .child(el().size(6., 6.).radius(3.).fill(color)),
        );
    }
    let detail = if recent {
        format!("{} · {}", short(&item.repo), item.age)
    } else {
        item.slot.clone()
    };
    let title = if recent && item.avatar.is_some() {
        format!("{}  ·  {}", item.title, item.summary)
    } else {
        item.title.clone()
    };
    line.h(if recent { 38. } else { 30. })
        .child(
            label(
                title,
                13.,
                400.,
                if selected || recent { t.ink } else { t.muted },
            )
            .grow(1.)
            .min_w(0.)
            .truncate(),
        )
        .child(
            label(
                detail,
                11.5,
                400.,
                if recent { t.quiet } else { tone(item, t) },
            )
            .max_w(if recent { 180. } else { 96. })
            .truncate(),
        )
}
fn short(repo: &str) -> &str {
    repo.rsplit('/').next().unwrap_or(repo)
}

fn boxes(s: &State, t: &Theme) -> El {
    let query = s.box_query.text.trim().to_lowercase();
    let mut list = scroll("box-picker").px(8.).pb(12.);
    let mut count = 0;
    list = list.child(
        row()
            .w_full()
            .center_y()
            .pt(12.)
            .pl(8.)
            .child(label("Boxes", 11.5, 500., t.quiet))
            .child(grow())
            .child(
                action("new-box", "New Box", t)
                    .size(28., 28.)
                    .child(glyph("plus", 14., t.muted))
                    .on_press(|s: &mut State| s.web("newBox")),
            ),
    );
    for entry in &s.list.boxes {
        if !entry.name.to_lowercase().contains(&query)
            && !entry.repo.to_lowercase().contains(&query)
            && !entry
                .projects
                .iter()
                .any(|project| project.to_lowercase().contains(&query))
        {
            continue;
        }
        count += 1;
        let id = entry.id.clone();
        let mut project = short(&entry.repo).to_owned();
        if entry.shared > 0 {
            project.push_str(&format!(" +{}", entry.shared));
        }
        list = list.child(
            action(
                &format!("box-{id}"),
                &format!("Open {} in {}", entry.name, entry.repo),
                t,
            )
            .w_full()
            .h(30.)
            .px(8.)
            .gap(8.)
            .child(glyph("box", 14., t.quiet))
            .child(
                label(&entry.name, 12.5, 400., t.ink)
                    .font(crate::markdown::mono(12.5, 18.))
                    .grow(1.)
                    .min_w(0.)
                    .truncate(),
            )
            .child(label(project, 11.5, 400., t.quiet).max_w(104.).truncate())
            .on_press(move |s: &mut State| {
                s.request(serde_json::json!({"op":"web","route":"box","id":id}))
            }),
        );
    }

    if count == 0 {
        list = list.child(
            label(
                if query.is_empty() {
                    "No Boxes yet"
                } else {
                    "No matching Boxes"
                },
                13.,
                400.,
                t.quiet,
            )
            .padding(8.),
        );
    }
    col()
        .grow(1.)
        .min_h(0.)
        .w_full()
        .child(
            row()
                .w_full()
                .center_y()
                .padding(10.)
                .gap(6.)
                .child(glyph("search", 16., t.muted))
                .child(
                    text_input(&s.box_query, sans(13., 400., 18.))
                        .key("box-query")
                        .label("Find a Box or project")
                        .placeholder("Find a Box or project", t.muted)
                        .single_line()
                        .grow(1.)
                        .h(24.)
                        .color(t.ink)
                        .on_edit(|s: &mut State| &mut s.box_query),
                )
                .child(
                    action("close-boxes", "Close Boxes", t)
                        .size(26., 26.)
                        .child(glyph("x", 14., t.muted))
                        .on_press(|s: &mut State| s.boxes_open = false),
                ),
        )
        .child(list)
}

fn sessions(s: &State, t: &Theme) -> El {
    let mut list = scroll("sidebar").px(8.).pt(2.).pb(16.);
    if s.searching {
        list = list.child(
            row()
                .center_y()
                .w_full()
                .gap(6.)
                .padding(6.)
                .fill(t.raised)
                .radius(10.)
                .child(glyph("search", 16., t.muted))
                .child(
                    text_input(&s.search, sans(13., 400., 18.))
                        .key("query")
                        .label("Search sessions")
                        .single_line()
                        .h(24.)
                        .py(3.)
                        .grow(1.)
                        .color(t.ink)
                        .placeholder("Search sessions", t.muted)
                        .on_edit(|s: &mut State| &mut s.search),
                )
                .child(
                    action("close-search", "Clear search", t)
                        .size(24., 24.)
                        .child(glyph("x", 14., t.muted))
                        .on_press(|s: &mut State| s.searching = false),
                ),
        );
        let query = s.search.text.to_lowercase();
        for item in s.list.items.iter().chain(&s.list.crew).filter(|i| {
            format!("{} {} {}", i.title, i.repo, i.summary)
                .to_lowercase()
                .contains(&query)
        }) {
            list = list.child(session(s, item, t, "search"));
        }
        return list;
    }
    let count = s
        .list
        .items
        .iter()
        .take_while(|item| item.avatar.is_some())
        .count();
    if count == 0 && s.connected {
        list = list.child(
            action("add-captain", "Add a Captain", t)
                .w_full()
                .h(54.)
                .px(8.)
                .gap(11.)
                .child(
                    el().size(38., 38.)
                        .center()
                        .radius(11.)
                        .border(1.5, t.border)
                        .border_dash(4., 3.)
                        .child(glyph("helm", 18., t.quiet)),
                )
                .child(
                    col()
                        .grow(1.)
                        .child(label("Add a Captain", 13., 550., t.ink))
                        .child(label("Runs a crew of threads for you", 12.5, 400., t.quiet)),
                )
                .on_press(|s: &mut State| {
                    s.navigate(String::new(), false);
                    s.captain = true;
                }),
        );
    }
    for item in &s.list.items[..count] {
        list = list.child(session(s, item, t, "sidebar"));
        for child in s.list.crew.iter().filter(|c| {
            c.parent.as_ref() == Some(&item.id) && (s.current == item.id || s.current == c.id)
        }) {
            list = list.child(col().pl(20.).w_full().child(session(s, child, t, "crew")));
        }
    }
    for (n, group) in s.list.items[count..]
        .chunk_by(|a, b| a.repo == b.repo)
        .enumerate()
    {
        let repo = group[0].repo.clone();
        let closed = s.folds.contains(&repo);
        if n > 0 {
            list = list.child(el().h(8.));
        } else if repo != "No project" {
            list = list
                .child(el().h(12.))
                .child(el().h(1.).w_full().fill(t.border))
                .child(el().h(8.));
        }
        let name = short(&repo);
        let key = repo.clone();
        list = list.child(
            action(&format!("fold-{repo}"), name, t)
                .w_full()
                .h(28.)
                .pl(8.)
                .pr(5.)
                .gap(5.)
                .child(glyph(
                    if closed {
                        "chevronRight"
                    } else {
                        "chevronDown"
                    },
                    12.,
                    t.quiet,
                ))
                .child(
                    label(name, 11.5, 500., t.quiet)
                        .grow(1.)
                        .min_w(0.)
                        .truncate(),
                )
                .child(label(group.len().to_string(), 11., 400., t.quiet))
                .on_press(move |s: &mut State| {
                    if !s.folds.remove(&key) {
                        s.folds.insert(key.clone());
                    }
                }),
        );
        if closed {
            continue;
        }
        let all = s.expanded.contains(&repo);
        let mut items = col().w_full().key(format!("group-{repo}"));
        for item in group.iter().take(if all { group.len() } else { 5 }) {
            items = items.child(session(s, item, t, "sidebar"));
        }
        if group.len() > 5 && !all {
            items = items.child(
                button(
                    &format!("more-{repo}"),
                    &format!("Show {} more", group.len() - 5),
                    t,
                )
                .on_press(move |s: &mut State| {
                    s.expanded.insert(repo.clone());
                }),
            );
        }
        list = list.child(appear(items));
    }
    list
}
fn circle(key: &'static str, title: &str, size: f32, t: &Theme) -> El {
    action(key, title, t)
        .size(size, size)
        .radius(size / 2.)
        .border(1., t.border)
        .fill(t.field)
        .shadow(3., 9., t.shadow)
        .child(glyph(key, 16., t.ink))
}
fn menu(t: &Theme, dark: bool, s: &State) -> El {
    let mut panel = col()
        .key("actions")
        .w(192.)
        .padding(5.)
        .radius(14.)
        .fill(t.surface)
        .border(1., t.border)
        .shadow(6., 18., t.shadow);
    panel = panel.child(
        label(&s.host, 11., 400., t.quiet)
            .padding(8.)
            .max_w(180.)
            .truncate(),
    );
    if !s.local {
        panel = panel.child(button("login", "Sign in to Cloudflare", t).on_press(
            |s: &mut State| {
                s.menu = false;
                s.login();
            },
        ));
    }
    for (key, title) in [
        (
            if dark { "sun" } else { "moon" },
            if dark { "Light mode" } else { "Dark mode" },
        ),
        ("globe", "Switch server"),
        ("box", "New Box"),
        ("external", "Open full web app"),
        ("sidebar", "Hide sidebar"),
        ("refresh", "Refresh"),
    ] {
        panel = panel.child(
            action(&format!("menu-{key}"), title, t)
                .disabled(key == "globe" && (s.sending.is_some() || s.logging_in))
                .w_full()
                .h(32.)
                .px(8.)
                .gap(8.)
                .child(glyph(key, 15., t.muted))
                .child(label(title, 13., 400., t.ink).grow(1.))
                .on_press(move |s: &mut State| {
                    s.menu = false;
                    match key {
                        "sun" | "moon" => s.dark = Some(!dark),
                        "sidebar" => s.collapsed = true,
                        "globe" => s.choose_server(),
                        "box" => s.web("newBox"),
                        "external" => s.full(),
                        _ => s.refresh(),
                    }
                }),
        );
    }
    appear(panel.absolute(t.sidebar - 202., 44.))
}
pub fn sidebar(s: &State, t: &Theme, dark: bool) -> El {
    let mut tabs = row()
        .fill(t.raised)
        .radius(9.)
        .border(1., t.border)
        .padding(2.)
        .center_y();
    if s.desk {
        tabs = tabs.child(
            el().key("active-tab")
                .absolute(75., 2.)
                .size(70., 26.)
                .radius(6.)
                .fill(t.surface)
                .motion(motion::SNAPPY),
        );
    }
    for (key, name, icon, desk) in [
        ("home", "Home", "helm", false),
        ("desk", "Desk", "list", true),
    ] {
        let mut tab = action(key, name, t)
            .h(26.)
            .w(72.)
            .gap(6.)
            .child(glyph(icon, 15., t.muted))
            .child(label(name, 12., 500., t.muted));
        if desk && !s.list.asks.is_empty() {
            tab = tab
                .w(90.)
                .child(label(s.list.asks.len().to_string(), 11., 600., t.accent));
        }
        tabs = tabs.child(tab.on_press(move |s: &mut State| s.navigate(String::new(), desk)));
    }
    let mut rail = col()
        .key("rail")
        .w(t.sidebar - 1.)
        .h_full()
        .child(
            row()
                .w_full()
                .h(48.)
                .pl(16.)
                .pr(10.)
                .center_y()
                .child(
                    action("new", "New session", t)
                        .h(32.)
                        .px(8.)
                        .gap(8.)
                        .child(glyph("plus", 16., t.ink))
                        .child(label("New session", 13., 550., t.ink))
                        .on_press(|s: &mut State, tx: &mut Tx| {
                            s.navigate(String::new(), false);
                            tx.focus("composer", false);
                        }),
                )
                .child(grow())
                .child(circle("more", "More", 30., t).on_press(|s: &mut State| s.menu = !s.menu)),
        )
        .child(if s.host.is_empty() {
            el()
        } else {
            action("servers", "Switch server", t)
                .w(t.sidebar - 24.)
                .ml(12.)
                .h(30.)
                .gap(7.)
                .px(10.)
                .disabled(s.sending.is_some() || s.logging_in)
                .child(glyph(
                    if s.local { "monitor" } else { "globe" },
                    14.,
                    t.muted,
                ))
                .child(
                    label(&s.host, 12., 500., t.muted)
                        .grow(1.)
                        .min_w(0.)
                        .truncate(),
                )
                .child(glyph("chevronDown", 12., t.muted))
                .on_press(State::choose_server)
        })
        .child(if s.boxes_open {
            boxes(s, t)
        } else {
            sessions(s, t)
        })
        .child(
            action("boxes", "Boxes", t)
                .w(t.sidebar - 16.)
                .ml(8.)
                .h(38.)
                .px(8.)
                .gap(8.)
                .child(glyph("box", 16., t.accent))
                .child(label("Boxes", 13., 550., t.ink))
                .child(grow())
                .child(label(s.list.boxes.len().to_string(), 12., 400., t.quiet))
                .child(glyph(
                    if s.boxes_open {
                        "chevronDown"
                    } else {
                        "chevronRight"
                    },
                    13.,
                    t.quiet,
                ))
                .on_press(|s: &mut State, tx: &mut Tx| {
                    s.menu = false;
                    s.searching = false;
                    s.boxes_open = !s.boxes_open;
                    if s.boxes_open {
                        s.box_query = Default::default();
                        tx.focus("box-query", false);
                    }
                }),
        )
        .child(el().w_full().h(1.).fill(t.border))
        .child(
            row()
                .w_full()
                .h(48.)
                .px(10.)
                .center_y()
                .gap(6.)
                .child(tabs)
                .child(grow())
                .child(
                    circle("settings", "Settings", 32., t)
                        .on_press(|s: &mut State| s.web("settings")),
                )
                .child(circle("search", "Search", 32., t).on_press(
                    |s: &mut State, tx: &mut Tx| {
                        s.boxes_open = false;
                        s.searching = !s.searching;
                        s.menu = false;
                        if s.searching {
                            tx.focus("query", false);
                        }
                    },
                )),
        );
    if s.menu {
        rail = rail.child(menu(t, dark, s));
    }
    rail
}
