#!/usr/bin/env python3
"""Bundle the Smart Helmet Control Center into ONE self-contained HTML file.

Usage:
    python3 bundle.py                 # writes smart_helmet_control_center.html
    python3 bundle.py my_copy.html    # choose the output name

The result inlines css/app.css and js/app.js into index.html, so you can copy that
single file anywhere (USB stick, phone, e-mail) and open it with a double-click.
No server, no folders, no internet needed (only the Google Fonts link stays online;
without internet the page falls back to system fonts and still works).
"""

import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))


def read(rel):
    with open(os.path.join(ROOT, rel), "r", encoding="utf-8") as f:
        return f.read()


def main():
    out_name = sys.argv[1] if len(sys.argv) > 1 else "smart_helmet_control_center.html"

    html = read("index.html")
    css = read("css/app.css")
    js = read("js/app.js")

    # Safety: these sequences would break the <style>/<script> blocks.
    for name, blob in (("css/app.css", css), ("js/app.js", js)):
        lowered = blob.lower()
        for bad in ("</style", "</script"):
            if bad in lowered:
                sys.exit("Refusing to inline %s: it contains %s" % (name, bad))

    link_tag = '<link rel="stylesheet" href="css/app.css">'
    script_tag = '<script src="js/app.js"></script>'
    if link_tag not in html or script_tag not in html:
        sys.exit("index.html no longer contains the expected css/js tags - update bundle.py")

    html = html.replace(link_tag, "<style>\n" + css + "\n</style>")
    html = html.replace(script_tag, "<script>\n" + js + "\n</script>")

    out_path = os.path.join(ROOT, out_name)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)

    kb = os.path.getsize(out_path) / 1024.0
    print("Wrote %s (%.0f KB) - open it by double-clicking." % (out_name, kb))


if __name__ == "__main__":
    main()
