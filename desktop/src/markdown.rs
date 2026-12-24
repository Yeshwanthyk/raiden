use crate::{
    State,
    theme::{Theme, glyph, palette},
    view::{action, grow, label, sans},
};
use rune::{Color, El, Family, TextStyle, Tx, col, row, text};
use rune_kit::{Markdown, MarkdownStyle};
use std::sync::LazyLock;
use url::Url;

pub fn mono(size: f32, height: f32) -> TextStyle {
    TextStyle::new(size, 400.)
        .family(Family::SystemMono)
        .lh(height)
}

// Keep the chat typography in sync with .answer and [data-markdown] in app.css.
fn style(dark: bool) -> MarkdownStyle {
    let t = palette(dark);
    MarkdownStyle::neutral(dark)
        .text(t.ink)
        .muted(t.muted)
        .link(t.link)
        .link_underline(Color::TRANSPARENT)
        .body_font(sans(15., 400., 24.))
        .strong_weight(650.)
        .heading_color(t.ink)
        .heading_font(1, sans(18., 650., 25.))
        .heading_font(2, sans(16.5, 650., 23.))
        .heading_font(3, sans(15., 650., 21.))
        .heading_margin(1, 22., 7.)
        .heading_margin(2, 20., 7.)
        .heading_margin(3, 18., 6.)
        .paragraph_margin(0., 12.)
        .list(21., 3.)
        .quote(t.border, 2., 12., t.muted)
        .rule(t.border)
        .inline_code_font(0.88, 400.)
        .inline_code_bg(t.raised)
        .inline_code_pad(4.)
        .shortcut_keycaps(false)
        .code_block_font(mono(12.5, 20.))
        .code_block(t.surface, Color::TRANSPARENT)
        .code_block_radius(0.)
        .code_block_padding(14., 12.)
        .code_margin(12., 12.)
        .table(t.border, t.raised)
        .table_font(sans(14., 400., 23.))
        .table_header_weight(600.)
        .table_header_text(t.ink)
        .table_cell_padding(10., 5.)
        .table_column_rules(Some(t.border))
        .table_radius(0.)
        .table_margin(0., 12.)
}

fn web_link(target: &str) -> bool {
    Url::parse(target).is_ok_and(|url| {
        matches!(url.scheme(), "https" | "http")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

fn code_card(key: String, language: &str, source: &str, block: El, t: &Theme) -> El {
    let block = if matches!(language, "diff" | "patch") || source.is_empty() {
        block
    } else {
        let count = source.lines().count();
        let digits = count.to_string().len();
        let numbers = (1..=count)
            .map(|line| format!("{line:>digits$}"))
            .collect::<Vec<_>>()
            .join("\n");
        row()
            .w_full()
            .min_w(0.)
            .child(
                text(numbers)
                    .font(mono(12.5, 20.))
                    .color(t.quiet.alpha(0.55))
                    .pl(14.)
                    .pt(12.),
            )
            .child(block.min_w(0.).shrink().grow(1.))
    };
    let source = source.to_owned();
    let header = row()
        .w_full()
        .h(34.)
        .center_y()
        .pl(12.)
        .pr(4.)
        .fill(t.surface)
        .child(
            text(language.to_string())
                .font(mono(11.5, 16.))
                .color(t.muted)
                .truncate(),
        )
        .child(grow())
        .child(
            action(&key, "Copy code", t)
                .h(24.)
                .px(8.)
                .child(label("Copy", 11.5, 500., t.muted))
                .on_press(move |_: &mut State, tx: &mut Tx| tx.copy(source.clone())),
        );
    col()
        .w_full()
        .min_w(0.)
        .radius(8.)
        .border(1., t.border)
        .fill(t.surface)
        .clip_rounded(8.)
        .child(header)
        .child(rune::el().w_full().h(1.).fill(t.border))
        .child(block)
}

pub fn answer(
    key: String,
    source: &str,
    rendered: Option<&str>,
    width: f32,
    dark: bool,
    streaming: bool,
) -> El {
    static LIGHT: LazyLock<MarkdownStyle> = LazyLock::new(|| style(false));
    static DARK: LazyLock<MarkdownStyle> = LazyLock::new(|| style(true));
    let t = palette(dark);
    let style = if dark { &*DARK } else { &*LIGHT };
    let code_key = key.clone();
    let diff_key = key.clone();
    let doc = Markdown::new(rendered.unwrap_or(source))
        .key(format!("text-{key}"))
        .streaming(streaming)
        .selectable(true)
        .tasks_read_only()
        .scroll_wide(true)
        .wrap_anywhere(true)
        .link_targets(web_link)
        .on_link_tx(|s: &mut State, url, tx| {
            if tx.open_url_redacted(url).is_err() {
                s.error = "Could not open the link.".into();
            }
        })
        .on_link_key("browser")
        .code_frame_key((dark, &key))
        .code_frame(move |block, info| {
            code_card(
                format!("copy-code-{code_key}-{}", info.index),
                info.language.unwrap_or("text"),
                info.source,
                block,
                t,
            )
        })
        .diff_frame(move |block, info| {
            code_card(
                format!("copy-diff-{diff_key}-{}", info.index),
                "diff",
                info.source,
                block,
                t,
            )
        })
        .render(&style.clone().text_width(width));
    let mut turn = col().key(key.clone()).w_full().min_w(0.).gap(8.).child(doc);
    if !streaming && !source.trim().is_empty() {
        let raw = source.to_owned();
        turn = turn.child(
            action(&format!("copy-{key}"), "Copy response", t)
                .size(28., 28.)
                .ml(-7.)
                .child(glyph("copy", 14., t.quiet))
                .on_press(move |_: &mut State, tx: &mut Tx| tx.copy(raw.clone())),
        );
    }
    turn
}
