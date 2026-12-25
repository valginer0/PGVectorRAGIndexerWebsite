#!/usr/bin/env python3
"""Watch the finished demo videos and compare them with manifest.json.

A video fails when a chapter is missing, when the app does not show what the
chapter promises, or when an error, an empty tab or a locked feature is on
screen. The page's "jump to" buttons must match where the chapters really start. Text is read from the picture itself, so a video that was filmed badly
cannot pass because the script that filmed it was right.

Usage: check_demo.py [--base old-manifest.json] [--only name,name] [--report file]

--base is the manifest already published. Anything it promised that the new one
does not must be listed under "removed", with a reason.
Needs ffmpeg, tesseract, numpy and Pillow.
"""
import argparse
import json
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

HERE = Path(__file__).resolve().parent
SITE = HERE.parent.parent / "public"
W, H, PANEL = 1920, 1080, 480
HEADING_TOP = 135  # below the product name and the video's title


def squash(text):
    """Letters and digits only, and one letter for those that OCR confuses."""
    text = re.sub(r"[|!i1]", "l", text.lower()).replace("0", "o")
    return re.sub(r"[^a-z0-9]", "", text)


def read(image, mode, scale=2):
    big = ImageOps.invert(image).resize((round(image.width * scale), round(image.height * scale)), Image.LANCZOS)
    out = subprocess.run(["tesseract", "-", "-", "--psm", str(mode)], input=ppm(big),
                         capture_output=True, check=True, env={"OMP_THREAD_LIMIT": "1", "PATH": "/usr/bin:/bin:/usr/local/bin"})
    return out.stdout.decode()


def ppm(image):
    return b"P5 %d %d 255\n" % image.size + image.tobytes()


def frames(path):
    """One picture a second, skipping those that look like the one before."""
    ff = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-i", str(path), "-vf", "fps=1",
                           "-f", "rawvideo", "-pix_fmt", "gray", "-"], stdout=subprocess.PIPE)
    last, second = None, -1
    while len(raw := ff.stdout.read(W * H)) == W * H:
        second += 1
        a = np.frombuffer(raw, np.uint8).reshape(H, W)
        if last is None or np.count_nonzero(np.abs(a[::2, ::2].astype(np.int16) - last) > 40) > 60:
            last = a[::2, ::2].astype(np.int16)
            yield second, Image.fromarray(a)
    if ff.wait():
        raise RuntimeError(f"ffmpeg could not read {path}")


def look(item):
    second, image = item
    panel = read(image.crop((0, HEADING_TOP, PANEL - 4, H)), 6)
    panel = re.sub(r"(?m)^[^A-Za-z0-9]+$", "", panel)  # specks read as "|", which squash() takes for an l
    # The app is read twice: as columns of text and as scattered labels.
    app = image.crop((PANEL + 4, 0, W, H))
    return second, panel, read(app, 11) + "\n" + read(app, 6), app


def look_again(app):
    """OCR sometimes skips a line that is plainly there. Other sizes bring it back."""
    return "".join(squash(read(app, mode, scale)) for mode, scale in ((11, 1.5), (6, 2.5), (11, 3)))


def check_video(name, video, forbidden, jumps):
    path = SITE / video["file"]
    if not path.is_file():
        return [f"{name}: {video['file']} does not exist"], []
    size = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
                           "stream=width,height", "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout.strip()
    if size != f"{W},{H}":
        return [f"{name}: the picture is {size}, not {W},{H}"], []
    with ThreadPoolExecutor() as pool:
        seen = list(pool.map(look, frames(path)))
    problems, report = [], []
    # Longest heading first: "Organization" is also the start of others.
    headings = sorted(video["chapters"], key=lambda c: -len(c["heading"]))
    found = {c["id"]: [] for c in video["chapters"]}
    current = None
    for second, panel, app, image in seen:
        text = squash(panel)
        current = next((c["id"] for c in headings if text.startswith(squash(c["heading"]))), current)
        if current:
            found[current].append((second, app, image))
        for pattern in forbidden:
            if m := re.search(pattern, panel + "\n" + app, re.I):
                problems.append(f"{name} at {second} s: \"{m.group(0)}\" is on screen")
    for c in video["chapters"]:
        got = found[c["id"]]
        if not got:
            problems.append(f"{name}: chapter \"{c['heading']}\" is not in the video")
            continue
        text = "".join(squash(app) for _, app, _ in got)
        missing = [t for t in c["shows"] if squash(t) not in text]
        if missing:
            with ThreadPoolExecutor() as pool:
                text = "".join(pool.map(look_again, [image for _, _, image in got]))
            missing = [t for t in missing if squash(t) not in text]
        problems += [f"{name}, \"{c['heading']}\" (from {got[0][0]} s): the app never shows \"{t}\"" for t in missing]
        if c["id"] in jumps and abs(jumps[c["id"]] - got[0][0]) > 2:
            problems.append(f"demo.html: the button for \"{c['heading']}\" jumps to {jumps[c['id']]} s, "
                            f"but it starts at {got[0][0]} s")
        report.append(f"{name:8} {got[0][0]:4} s  {c['heading']}: {len(c['shows']) - len(missing)} of {len(c['shows'])}")
    return problems, report


def check_plan(manifest):
    """The tour must have a chapter for every tab and Organization page of the app."""
    tour = manifest["videos"]["tour"]["chapters"]
    covered = {c.get("tab") for c in tour}
    problems = [f"tour: no chapter for the tab \"{t}\"" for t in manifest["tabs"] if t not in covered]
    problems += [f"{v}, \"{c['heading']}\": says nothing about what the app must show"
                 for v, video in manifest["videos"].items() for c in video["chapters"]
                 if not c["shows"] and not c.get("words_only")]
    return problems


def promises(manifest):
    yield from (f"tab: {t}" for t in manifest["tabs"])
    for v, video in manifest["videos"].items():
        yield f"video: {v}"
        for c in video["chapters"]:
            yield f"{v}: {c['id']}"
            yield from (f"{v}: {c['id']}: {t}" for t in c["shows"])


def check_removed(old, new):
    explained = {r["what"]: r.get("why", "").strip() for r in new.get("removed", [])}
    now = set(promises(new))
    return [f"\"{p}\" was in the published demos and is gone. Put it back, or list it under "
            f"\"removed\" with the reason."
            for p in promises(old) if p not in now and not any(
                why and (p == what or p.startswith(what + ":")) for what, why in explained.items())]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", default=HERE / "manifest.json")
    ap.add_argument("--base")
    ap.add_argument("--only")
    ap.add_argument("--report")
    args = ap.parse_args()
    manifest = json.loads(Path(args.manifest).read_text())
    problems, report = check_plan(manifest), []
    if args.base and Path(args.base).is_file() and Path(args.base).stat().st_size:
        problems += check_removed(json.loads(Path(args.base).read_text()), manifest)
    page = (SITE.parent / "demo.html").read_text()
    jumps = {i: int(t) for t, i in re.findall(r'data-seek="(\d+)" data-chapter="([\w-]+)"', page)}
    for name, video in manifest["videos"].items():
        if args.only and name not in args.only.split(","):
            continue
        p, r = check_video(name, video, manifest["never_on_screen"],
                           jumps if name == "tour" else {})
        problems += p
        report += r
    text = "\n".join(report + [""] + ([f"FAILED: {p}" for p in problems] or ["Everything promised is on screen."]))
    print(text)
    if args.report:
        Path(args.report).write_text(text + "\n")
    sys.exit(bool(problems))


if __name__ == "__main__":
    main()
