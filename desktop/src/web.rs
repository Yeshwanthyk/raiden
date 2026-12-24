use super::{
    State,
    theme::Theme,
    view::{button, grow, label},
};
use rune::{El, NativeView, Tx, col, el, row};
use std::time::Duration;

pub struct Site {
    slot: NativeView,
    url: String,
    page: Option<wry::WebView>,
}

impl Site {
    pub fn new(url: String) -> Self {
        Self {
            slot: NativeView::new(),
            page: None,
            url,
        }
    }
    pub fn view(&self, t: &Theme, host: &str) -> El {
        col()
            .w_full()
            .h_full()
            .fill(t.bg)
            .child(
                row()
                    .h(36.)
                    .center_y()
                    .w_full()
                    .px(8.)
                    .child(
                        button("native", "‹  Back to native", t).on_press(|s: &mut State| {
                            s.site = None;
                        }),
                    )
                    .child(grow())
                    .child(label(host, 12., 500., t.muted))
                    .child(grow())
                    .child(button("reload", "Reload", t).on_press(|s: &mut State| {
                        if let Some(page) = s.site.as_ref().and_then(|site| site.page.as_ref()) {
                            let _ = page.reload();
                        }
                    })),
            )
            .child(el().key("site").w_full().grow(1.).native_view(&self.slot))
    }
}
pub fn mount(s: &mut State, _: f64, tx: &mut Tx) -> bool {
    let Some(site) = s.site.as_mut() else {
        return false;
    };
    if site.page.is_some() {
        return false;
    }
    if !site.slot.in_window() {
        tx.wake_after(Duration::from_millis(16));
        return false;
    }
    let origin = site.url.clone();
    let builder = wry::WebViewBuilder::new()
        .with_url(&site.url)
        .with_on_page_load_handler(move |phase, url| {
            if cfg!(debug_assertions) && matches!(phase, wry::PageLoadEvent::Finished) {
                eprintln!(
                    "Raiden Web loaded {}",
                    if url == origin {
                        "requested page"
                    } else {
                        "redirect"
                    }
                );
            }
        });
    match builder.build_as_child(&site.slot) {
        Ok(page) => site.page = Some(page),
        Err(error) => {
            s.site = None;
            s.error = format!("Could not open Raiden Web: {error}");
        }
    }
    true
}
