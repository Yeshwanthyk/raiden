"""Inlines the styles, scripts, fonts, art and the two zerolang wasm modules into public/index.html."""
import base64, pathlib
root = pathlib.Path(__file__).parent; src = root / "src"
b64 = lambda p: base64.b64encode((src / p).read_bytes()).decode()
js = "\n".join((src / n).read_text() for n in ("kit.js", "crew.js", "rest.js"))
js = js.replace("@NOISE@", b64("wasm/noise_grad_2d.wasm")).replace("@SPRING@", b64("wasm/spring_damper_crit_f32.wasm")).replace("@HEADS@", "data:image/webp;base64," + b64("art/heads.webp"))
css = (src / "style.css").read_text().replace("@F5@", "data:font/woff2;base64," + b64("art/mplus-500.woff2")).replace("@F9@", "data:font/woff2;base64," + b64("art/mplus-900.woff2"))
html = (src / "index.html").read_text().replace("@CSS@", css).replace("@JS@", js).replace("favicon-32.png", "data:image/png;base64," + b64("art/favicon-32.png"))
(root / "public").mkdir(exist_ok=True); (root / "public/index.html").write_text(html); print(len(html) // 1024, "KB")
