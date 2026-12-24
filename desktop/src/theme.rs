use rune::{Color, Cx, El, Pixels, el, hex};
use std::{collections::HashMap, sync::LazyLock};

const CSS: &str = include_str!("../../src/ui/app.css");
pub struct Theme {
    pub bg: Color,
    pub ink: Color,
    pub quiet: Color,
    pub muted: Color,
    pub raised: Color,
    pub surface: Color,
    pub field: Color,
    pub well: Color,
    pub tray: Color,
    pub link: Color,
    pub bubble: Color,
    pub accent: Color,
    pub on_accent: Color,
    pub working: Color,
    pub done: Color,
    pub danger: Color,
    pub hover: Color,
    pub selected: Color,
    pub border: Color,
    pub shadow: Color,
    pub sidebar: f32,
}
fn theme(dark: bool) -> Theme {
    let (light, night) = CSS.split_once(":root[data-theme=\"dark\"]").unwrap();
    let vars = |sheet: &'static str, name: &str| {
        sheet
            .split_once(&format!("--{name}: "))
            .unwrap()
            .1
            .split(';')
            .next()
            .unwrap()
    };
    let color = |name| hex(vars(if dark { night } else { light }, name)).unwrap();
    let tone = if dark { Color::WHITE } else { Color::BLACK };
    Theme {
        bg: color("bg"),
        ink: color("ink"),
        quiet: color("quiet"),
        muted: color("muted"),
        raised: color("raised"),
        surface: color("surface"),
        field: color("field"),
        well: color("well"),
        tray: color("tray"),
        link: color("link"),
        bubble: color("bubble"),
        accent: color("accent"),
        on_accent: color("accent-ink"),
        working: color("working"),
        done: color("done"),
        danger: color("danger"),
        hover: tone.alpha(0.045),
        selected: tone.alpha(0.075),
        border: tone.alpha(0.11),
        shadow: Color::BLACK.alpha(if dark { 0.34 } else { 0.07 }),
        sidebar: vars(light, "sidebar-width")
            .trim_end_matches("px")
            .parse()
            .unwrap(),
    }
}
pub fn palette(dark: bool) -> &'static Theme {
    static LIGHT: LazyLock<Theme> = LazyLock::new(|| theme(false));
    static DARK: LazyLock<Theme> = LazyLock::new(|| theme(true));
    if dark { &DARK } else { &LIGHT }
}
fn pixels(img: image::RgbaImage) -> Pixels {
    Pixels::from_rgba(img.width(), img.height(), img.into_raw())
}

pub fn avatar(id: &str, size: f32) -> El {
    thread_local! {static IMAGES:std::cell::RefCell<HashMap<String,Pixels>>=std::cell::RefCell::default();}
    IMAGES.with_borrow_mut(|images| {
        let pic = images.entry(id.into()).or_insert_with(|| {
            let path = crate::bridge::resources()
                .unwrap_or_else(|| {
                    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../public")
                })
                .join(format!("avatars/captain-{id}.png"));
            image::open(path)
                .map(|img| pixels(img.into_rgba8()))
                .unwrap_or_default()
        });
        el().size(size, size).pixels(pic).radius(size * 0.28)
    })
}
pub fn mascot(cx: &mut Cx<super::State>) -> El {
    thread_local! {static SPRITE:Vec<Pixels>={
        let sheet=image::load_from_memory(include_bytes!("../../public/sprites/idle.webp")).unwrap();
        (0..6).map(|n|pixels(sheet.crop_imm(n*64,0,64,64).into_rgba8())).collect()
    };}
    let frame = if cx.is_reduced_motion() {
        0
    } else {
        let now = cx.unix_ms();
        let period = 2200 / 6;
        cx.wake_at_unix(now + period - now.rem_euclid(period));
        (now / period).rem_euclid(6) as usize
    };
    SPRITE.with(|sprite| el().size(58., 58.).pixels(&sprite[frame]).ml(19.))
}

pub fn glyph(name: &'static str, size: f32, color: Color) -> El {
    thread_local! {static ICONS:std::cell::RefCell<HashMap<&'static str,rune::OwnedIcon>>=std::cell::RefCell::default();}
    ICONS.with_borrow_mut(|icons|{
        let icon=icons.entry(name).or_insert_with(||{
            let source=include_str!("../../src/ui/icon.tsx");
            let path=source.split_once(&format!("\n  {name}:")).unwrap().1.split('"').nth(1).unwrap();
            let weight=if name=="helm"{1.2}else{1.5};
            rune::OwnedIcon::svg(name,format!(r#"<svg viewBox="0 0 16 16"><path d="{path}" stroke="currentColor" stroke-width="{weight}" stroke-linejoin="round" stroke-linecap="round" fill="none"/></svg>"#))
        });
        rune::icon(icon.clone(),size).color(color)
    })
}

pub fn field(width: f32, height: f32, t: &Theme) -> El {
    thread_local! {static DOTS:Pixels={
        let mut points=vec![0;812*536*4];
        for y in (11..535).step_by(22){
            for x in (11..811).step_by(22){
                let distance=((x as f32-406.)/447.).hypot((y as f32-204.)/322.);
                let opacity=((0.75-distance)/0.65).clamp(0.,1.);
                for i in [y*812+x,y*812+x+1,(y+1)*812+x,(y+1)*812+x+1]{
                    points[i*4..i*4+4].copy_from_slice(&[255,255,255,(38.*opacity) as u8]);
                }
            }
        }
        Pixels::from_rgba(812,536,points)
    };}
    DOTS.with(|dots| {
        el().size(812., 536.)
            .absolute((width - 812.) / 2., height * 0.26 - 204.)
            .pixels(dots)
            .pixels_tint(t.ink)
            .radial_gradient(
                [0.5, 0.4],
                [226., 167.],
                [(0., t.accent.alpha(0.095)), (1., Color::TRANSPARENT)],
            )
    })
}
