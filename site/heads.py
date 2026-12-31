"""Cuts the 15 captain portraits out of their backgrounds into one 5x3 sheet, src/art/heads.webp.
The portraits are outlined in navy, so a flood from the edges stops at the outline."""
import pathlib, sys
from collections import deque
import numpy as np
from PIL import Image, ImageFilter
NAMES = "amber blaze cyan emerald falcon kitsune mecha owl panda panther ronin tiger valkyrie witch wolf".split()
root = pathlib.Path(__file__).parent
src = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else root.parent / "public/avatars"
T = 192
sheet = Image.new("RGBA", (T * 5, T * 3))
for i, n in enumerate(NAMES):
    im = Image.open(src / f"captain-{n}.png").convert("RGB")
    a = np.asarray(im).astype(int); h, w, _ = a.shape
    lum = a @ np.array([.3, .59, .11]); wall = lum < 112
    seen = np.zeros((h, w), bool); q = deque()
    for x in range(w): q.append((0, x))
    for y in range(int(h * .8)): q.append((y, 0)); q.append((y, w - 1))
    while q:
        y, x = q.popleft()
        if not (0 <= y < h and 0 <= x < w) or seen[y, x] or wall[y, x]: continue
        seen[y, x] = True; q.extend(((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)))
    # keep only the largest solid piece, so stray sparkles and dots go
    solid = ~seen; lab = np.zeros((h, w), int); best = (0, 0); k = 0
    for y0 in range(0, h, 2):
        for x0 in range(0, w, 2):
            if solid[y0, x0] and not lab[y0, x0]:
                k += 1; c = 0; q.append((y0, x0))
                while q:
                    y, x = q.popleft()
                    if not (0 <= y < h and 0 <= x < w) or lab[y, x] or not solid[y, x]: continue
                    lab[y, x] = k; c += 1; q.extend(((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)))
                best = max(best, (c, k))
    m = Image.fromarray(((lab == best[1]) * 255).astype("uint8")).filter(ImageFilter.GaussianBlur(.8))
    im.putalpha(m); sheet.paste(im.resize((T, T), Image.LANCZOS), (i % 5 * T, i // 5 * T))
sheet.save(root / "src/art/heads.webp", quality=88, method=6)
