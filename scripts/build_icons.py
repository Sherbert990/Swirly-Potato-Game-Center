#!/usr/bin/env python3
"""Rebuild assets/fonts/tabler-icons.{css,woff2} with only the icons the game uses.

Run it after using a new `ti-...` icon (tests/icons.test.js says when one is missing):
  pip install fonttools brotli
  npm pack @tabler/icons-webfont@2.47.0 && tar xzf tabler-icons-webfont-2.47.0.tgz
  python3 scripts/build_icons.py package
"""
import json
import pathlib
import re
import subprocess
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

REPO = pathlib.Path(__file__).resolve().parent.parent
pkg = pathlib.Path(sys.argv[1])
names = json.loads(subprocess.run(["node", "scripts/icons_used.js"], cwd=REPO, check=True, capture_output=True, text=True).stdout)
css = (pkg / "tabler-icons.css").read_text()
codes = {n: m[1] for n in names if (m := re.search(r"\.ti-%s:before\s*\{\s*content:\s*\"\\([0-9a-f]+)\"" % re.escape(n), css))}
if missing := set(names) - set(codes):
    sys.exit(f"Tabler 2.47.0 has no icon called: {', '.join(sorted(missing))}")

out = REPO / "assets/fonts"
font = TTFont(pkg / "fonts/tabler-icons.ttf")
for table in ("GSUB", "GPOS"):                # ligatures: unused, and fontTools can't read Tabler's
    if table in font:
        del font[table]
opts = subset.Options(flavor="woff2")
sub = subset.Subsetter(opts)
sub.populate(unicodes=[int(c, 16) for c in codes.values()])
sub.subset(font)
subset.save_font(font, out / "tabler-icons.woff2", opts)
rules = "\n".join(f'.ti-{n}:before{{content:"\\{c}"}}' for n, c in sorted(codes.items()))
(out / "tabler-icons.css").write_text(f"""/* Tabler Icons 2.47.0 (MIT, https://tabler.io/icons), only the icons the game uses.
   Made by scripts/build_icons.py; don't edit by hand. */
@font-face{{font-family:"tabler-icons";font-style:normal;font-weight:400;font-display:block;src:url("/assets/fonts/tabler-icons.woff2") format("woff2")}}
.ti{{font-family:"tabler-icons" !important;speak:none;font-style:normal;font-weight:normal;font-variant:normal;text-transform:none;line-height:1;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}}
{rules}
""")
print(len(codes), "icons")
