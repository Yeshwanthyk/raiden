use crate::{
    State,
    theme::{Theme, glyph},
    view::{action, appear, label},
};
use rune::{ClipboardContent, El, FileDialogOptions, Pixels, Tx, el, row};
use std::{
    io::Write,
    path::{Path, PathBuf},
};

pub struct Attachment {
    pub path: PathBuf,
    _paste: Option<tempfile::NamedTempFile>,
    thumbnail: Option<Pixels>,
}
fn thumbnail(path: &Path) -> Option<Pixels> {
    let image = image::ImageReader::open(path)
        .ok()?
        .decode()
        .ok()?
        .thumbnail(144, 144)
        .into_rgba8();
    Some(Pixels::from_rgba(
        image.width(),
        image.height(),
        image.into_raw(),
    ))
}
pub fn attach(s: &mut State, path: PathBuf, paste: Option<tempfile::NamedTempFile>) {
    if s.sending.is_some() {
        return;
    }
    let files = s.files.entry(s.current.clone()).or_default();
    if files.len() >= 4 {
        s.error = "Attach up to four files per message.".into();
        return;
    }
    if files.iter().any(|file| file.path == path) {
        return;
    }
    if !path
        .metadata()
        .is_ok_and(|info| info.is_file() && info.len() <= 95 * 1024 * 1024)
    {
        s.error = "Choose an image or video up to 95 MiB.".into();
        return;
    }
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let video = matches!(ext.as_str(), "mp4" | "webm" | "mov");
    if !video && !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp") {
        s.error = "Choose a PNG, JPEG, GIF, WebP, MP4, MOV or WebM file.".into();
        return;
    }
    files.push(Attachment {
        path: path.clone(),
        thumbnail: None,
        _paste: paste,
    });
    if !video {
        let generation = s.servers.generation;
        let id = s.current.clone();
        if let Some(handle) = s.handle.clone() {
            std::thread::spawn(move || {
                let thumb = thumbnail(&path);
                handle.update(move |s, _| {
                    if s.servers.generation != generation {
                        return;
                    }
                    if let Some(file) = s
                        .files
                        .get_mut(&id)
                        .and_then(|items| items.iter_mut().find(|file| file.path == path))
                    {
                        file.thumbnail = thumb;
                    }
                });
            });
        } else if let Some(file) = files.last_mut() {
            file.thumbnail = thumbnail(&path);
        }
    }
}
pub fn dropped(s: &mut State, paths: &[PathBuf], _: &mut Tx) {
    for path in paths {
        attach(s, path.clone(), None);
    }
}
pub fn pick(s: &mut State, tx: &mut Tx) {
    let generation = s.servers.generation;
    let id = s.current.clone();
    let options = FileDialogOptions {
        title: "Attach images or videos".into(),
        ..Default::default()
    }
    .filter(
        "Images and videos",
        &["png", "jpg", "jpeg", "webp", "gif", "mov", "mp4", "webm"],
    );
    tx.open_files(options, move |s: &mut State, result, tx| match result {
        _ if generation != s.servers.generation => {}
        Ok(Some(paths)) if s.current == id => dropped(s, &paths, tx),
        Err(error) => s.error = error.to_string(),
        _ => {}
    });
}
pub fn paste(s: &mut State, data: &ClipboardContent, tx: &mut Tx) -> bool {
    if let Some(pic) = data.image() {
        let file = tempfile::Builder::new()
            .prefix("image-")
            .suffix(".png")
            .tempfile()
            .and_then(|mut file| {
                file.write_all(pic.png())?;
                Ok(file)
            });
        match file {
            Ok(file) => attach(s, file.path().to_owned(), Some(file)),
            Err(error) => s.error = error.to_string(),
        }
    } else if !data.files().is_empty() {
        dropped(s, data.files(), tx);
    } else {
        return false;
    }
    true
}
pub fn strip(s: &State, t: &Theme) -> El {
    let mut strip = row().gap(8.).px(8.).py(4.);
    for (index, file) in s.files[&s.current].iter().enumerate() {
        let name = file.path.file_name().unwrap_or_default().to_string_lossy();
        let tile = if let Some(pic) = &file.thumbnail {
            el().size(64., 64.).pixels(pic).radius(10.)
        } else {
            el().size(64., 64.)
                .fill(t.raised)
                .radius(10.)
                .center()
                .child(
                    label(name.as_ref(), 11., 400., t.muted)
                        .max_w(60.)
                        .truncate(),
                )
        };
        let remove = action(&format!("remove-{index}"), &format!("Remove {name}"), t)
            .size(20., 20.)
            .radius(10.)
            .fill(t.surface)
            .border(1., t.border)
            .absolute(48., -3.)
            .disabled(s.sending.is_some())
            .child(glyph("x", 12., t.ink))
            .on_press(move |s: &mut State| {
                if let Some(files) = s.files.get_mut(&s.current)
                    && index < files.len()
                {
                    files.remove(index);
                }
            });
        strip = strip.child(appear(
            el().key(format!("attachment-{index}"))
                .size(64., 64.)
                .child(tile)
                .child(remove),
        ));
    }
    strip
}
