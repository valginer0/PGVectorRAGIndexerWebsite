#!/usr/bin/env python3
"""Drive the real RagVault desktop app with a real mouse and film it.

Usage: record.py <video name> --product DIR --keys keys.json --out DIR [--preview]

Run through record.sh, which provides the virtual screen. The app itself is
unchanged: it is started the way desktop_app/main.py starts it, next to a panel
that explains what is on screen. The scenes are in scenes.py.
--preview saves a still at the end of every caption instead of filming.
"""
import argparse
import json
import os
import signal
import subprocess
import sys
import traceback
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("name")
ap.add_argument("--product", required=True)
ap.add_argument("--keys", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--url", default="http://ragvault-server:8001")
ap.add_argument("--preview", action="store_true")
ap.add_argument("--only", help="comma-separated chapter ids (preview only)")
args = ap.parse_args()

HERE = Path(__file__).resolve().parent
OUT = Path(args.out).resolve() / args.name
OUT.mkdir(parents=True, exist_ok=True)
PRODUCT = Path(args.product).resolve()
W, H, PANEL = 1920, 1080, 480
KEYS = json.loads(Path(args.keys).read_text())
VERSION = (PRODUCT / "VERSION").read_text().strip()


def configure(user):
    """Write the app's own settings file, as if this person had set it up."""
    folder = Path(os.environ["XDG_CONFIG_HOME"]) / "PGVectorRAGIndexer"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "settings.json").write_text(json.dumps({
        "backend_mode": "remote", "backend_url": args.url, "api_key": KEYS[user],
        "wizard_complete": True, "wizard_completed_version": VERSION,
        "analytics_consent_shown": True, "client_id": "ridgeway-office-pc",
        "client_display_name": "Office PC"}))
    return KEYS[user]


sys.path[:0] = [str(PRODUCT), str(HERE)]
os.chdir("/srv/RidgewayPartners")
import scenes  # noqa: E402

configure(scenes.VIDEOS[args.name].get("user", "jane"))

from PySide6.QtCore import QPoint, QRect, Qt, QTimer  # noqa: E402
from PySide6.QtGui import QColor, QPalette, QRegion  # noqa: E402
from PySide6.QtWidgets import (QApplication, QLabel, QVBoxLayout, QWidget)  # noqa: E402

from desktop_app.ui.main_window import MainWindow  # noqa: E402
from version import __version__  # noqa: E402

TABS = ["Upload", "Search", "Documents", "Recent", "Health", "Folders", "Manage",
        "Organization", "Settings"]


class Panel(QWidget):
    """The explanation on the left: product, chapter, caption, tabs covered."""

    def __init__(self, title, show_tabs):
        super().__init__(None, Qt.FramelessWindowHint)
        self.setObjectName("panel")
        self.setAttribute(Qt.WA_StyledBackground)
        self.setStyleSheet(
            "#panel{background:#0b1020;border-right:2px solid #6366f1}"
            "QLabel{background:transparent;color:#f9fafb;font-family:Inter}")
        s = QApplication.primaryScreen().devicePixelRatio()
        px = lambda n: max(1, round(n / s))  # noqa: E731  sizes below are screen pixels
        self.setGeometry(0, 0, px(PANEL), px(H))
        lay = QVBoxLayout(self)
        lay.setContentsMargins(px(38), px(40), px(30), px(30))
        lay.setSpacing(px(14))

        def label(size, color="#f9fafb", weight=400):
            w = QLabel()
            w.setWordWrap(True)
            w.setStyleSheet(f"font-size:{px(size)}px;color:{color};font-weight:{weight}")
            lay.addWidget(w)
            return w
        self.brand = label(26, "#a5b4fc", 700)
        self.brand.setText(f"RagVault {VERSION}")
        self.kind = label(22, "#94a3b8")
        self.kind.setText(title)
        lay.addSpacing(px(26))
        self.head = label(42, "#ffffff", 700)
        self.text = label(30, "#e2e8f0")
        lay.addStretch()
        self.tabs = label(23, "#94a3b8")
        self.tabs.setTextFormat(Qt.RichText)
        label(18, "#94a3b8").setText("Demo data. All people and documents are invented.")
        self.show_tabs, self.done = show_tabs, []

    def chapter(self, head, tab):
        self.head.setText(head)
        if self.show_tabs:
            rows = []
            for t in TABS:
                mark, color, weight = "&nbsp;&nbsp;&nbsp;", "#64748b", 400
                if t == tab:
                    mark, color, weight = "▸", "#ffffff", 700
                elif t in self.done:
                    mark, color = "✓", "#34d399"
                rows.append(f"<tr><td width=26 style='color:{color}'>{mark}</td>"
                            f"<td style='color:{color};font-weight:{weight}'>{t}</td></tr>")
            self.tabs.setText("<table cellspacing=3>" + "".join(rows) + "</table>")
            if tab and tab not in self.done:
                self.done.append(tab)


class Ring(QWidget):
    """An outline drawn around the thing being talked about."""

    def __init__(self):
        super().__init__(None, Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint | Qt.Tool
                         | Qt.WindowTransparentForInput | Qt.BypassWindowManagerHint)
        self.setAttribute(Qt.WA_ShowWithoutActivating)
        self.setStyleSheet("background:#fbbf24")

    def around(self, rect, pad=5, width=3):
        r = rect.adjusted(-pad - width, -pad - width, pad + width, pad + width)
        self.setGeometry(r)
        full = QRect(0, 0, r.width(), r.height())
        self.setMask(QRegion(full).subtracted(QRegion(full.adjusted(width, width, -width, -width))))
        self.show()
        self.raise_()


class Stage:
    """What the scenes use. Methods marked 'yield from' take time on screen."""

    def __init__(self, app, window, panel):
        self.app, self.win, self.panel, self.ring = app, window, panel, Ring()
        self.scale = app.primaryScreen().devicePixelRatio()
        self.mouse = [W * 0.62, H * 0.6]
        self.log, self.shots = [], 0
        self.preview, self.configure = args.preview, configure

    # -- explanation -------------------------------------------------------
    def chapter(self, cid, head, tab=None):
        self.ring.hide()
        self.cid = cid
        self.panel.chapter(head, tab)
        self.panel.text.setText("")

    def say(self, text, hold=None):
        """Show a caption long enough to read it and look at the app."""
        self.panel.text.setText(text)
        seconds = hold or max(2.8, 1.2 + len(text.split()) * 0.33)
        yield 0.35 if self.preview else seconds
        if self.preview:
            self.still()

    def still(self):
        self.shots += 1
        subprocess.run(["import", "-window", "root", "-resize", "50%",
                        str(OUT / f"{self.shots:02d}-{self.cid}.png")], check=False)

    # -- mouse and keyboard ------------------------------------------------
    def x(self, *a):
        # Never wait for xdotool: a click may open a menu that runs its own loop.
        subprocess.Popen(["xdotool", *map(str, a)])

    def point(self, target, at=(0.5, 0.5)):
        """Screen pixel for a widget, a QRect in global coordinates or a QPoint."""
        if isinstance(target, QWidget):
            r = QRect(target.mapToGlobal(QPoint(0, 0)), target.size())
        elif isinstance(target, QRect):
            r = target
        else:
            return target.x() * self.scale, target.y() * self.scale
        return ((r.x() + r.width() * at[0]) * self.scale, (r.y() + r.height() * at[1]) * self.scale)

    def move(self, target, at=(0.5, 0.5)):
        tx, ty = self.point(target, at)
        sx, sy = self.mouse
        steps = 1 if self.preview else max(8, min(26, int(((tx - sx) ** 2 + (ty - sy) ** 2) ** .5 / 28)))
        for i in range(1, steps + 1):
            f = i / steps
            f = f * f * (3 - 2 * f)
            self.x("mousemove", round(sx + (tx - sx) * f), round(sy + (ty - sy) * f))
            yield 0.025
        self.mouse = [tx, ty]
        yield 0.2

    def click(self, target, at=(0.5, 0.5), button=1, double=False):
        yield from self.move(target, at)
        self.x("click", *(["--repeat", 2, "--delay", 120] if double else []), button)
        yield 0.45

    def type(self, text):
        self.x("type", "--delay", 5 if self.preview else 45, "--", text)
        yield len(text) * (0.012 if self.preview else 0.05) + 0.3

    def key(self, *names):
        self.x("key", *names)
        yield 0.35

    def mark(self, target, pad=5):
        r = target if isinstance(target, QRect) else QRect(target.mapToGlobal(QPoint(0, 0)), target.size())
        self.ring.around(r, pad)

    def unmark(self):
        self.ring.hide()

    # -- the app -----------------------------------------------------------
    def switch(self, tabs, i, chapter):
        """Click a tab, and change the heading in the same moment as the page."""
        bar = tabs.tabBar()
        r = bar.tabRect(i)
        yield from self.move(QRect(bar.mapToGlobal(r.topLeft()), r.size()))
        self.x("click", 1)
        waited = 0
        while tabs.currentIndex() != i:
            yield 0.03
            waited += 0.03
            if waited > 10:
                raise TimeoutError(f"tab {i} did not open")
        if chapter:
            self.chapter(*chapter)
        else:
            self.panel.text.setText("")  # the last caption was about the page before
        yield 0.3

    def tab(self, name, *chapter):
        bar = self.win.tabs.tabBar()
        i = TABS.index(name)
        assert bar.tabText(i) == name, f"tab {i} is {bar.tabText(i)}, not {name}"
        yield from self.switch(self.win.tabs, i, chapter)

    def subtab(self, name, *chapter):
        tabs = self.win.org_tab._sub_tabs
        names = [tabs.tabText(i) for i in range(tabs.count())]
        yield from self.switch(tabs, names.index(name), chapter)

    def cell(self, table, row, col):
        r = table.visualItemRect(table.item(row, col))
        return QRect(table.viewport().mapToGlobal(r.topLeft()), r.size())

    def rows(self, table, first, last):
        """The whole width of some rows, for mark()."""
        a, b = table.visualItemRect(table.item(first, 0)), table.visualItemRect(table.item(last, 0))
        r = QRect(0, a.y(), table.viewport().width(), b.bottom() - a.y())
        return QRect(table.viewport().mapToGlobal(r.topLeft()), r.size())

    def dialog(self):
        return self.app.activeModalWidget()

    def button(self, text, parent=None):
        from PySide6.QtWidgets import QPushButton
        # Kept, because Python drops a dialog's buttons when it drops the dialog.
        self.held = parent or self.dialog() or self.win
        for b in self.held.findChildren(QPushButton):
            if b.isVisible() and b.text().replace("&", "").strip() == text:
                return b
        raise LookupError(f"no button {text!r}")

    def menu(self, text, *caption):
        """Choose an entry of the open context menu. The caption is read with the pointer on it."""
        m = self.app.activePopupWidget()
        for a in m.actions():
            if a.text() == text:
                r = m.actionGeometry(a)
                entry = QRect(m.mapToGlobal(r.topLeft()), r.size())
                yield from self.move(entry)
                if caption:
                    yield from self.say(*caption)
                yield from self.click(entry)
                return
        raise LookupError(f"no menu entry {text!r}")

    def until(self, condition, what, limit=40):
        waited = 0
        while not condition():
            yield 0.1
            waited += 0.1
            if waited > limit:
                raise TimeoutError(what)
        yield 0.2


def dark(app):  # the palette set in desktop_app/main.py
    p = QPalette()
    for role, c in {"Window": "#111827", "WindowText": "#f9fafb", "Base": "#1f2937",
                    "AlternateBase": "#111827", "ToolTipBase": "#1f2937", "ToolTipText": "#f9fafb",
                    "Text": "#f9fafb", "Button": "#1f2937", "ButtonText": "#f9fafb",
                    "Link": "#6366f1", "Highlight": "#6366f1", "HighlightedText": "#ffffff"}.items():
        p.setColor(getattr(QPalette, role), QColor(c))
    for role in ("Text", "ButtonText", "WindowText"):
        p.setColor(QPalette.Disabled, getattr(QPalette, role), QColor("#4b5563"))
    app.setPalette(p)


def main():
    video = scenes.VIDEOS[args.name]
    app = QApplication(sys.argv[:1])
    app.setStyle("Fusion")
    app.setApplicationVersion(__version__)
    dark(app)
    s = app.primaryScreen().devicePixelRatio()
    window = MainWindow()
    app.setStyleSheet((PRODUCT / "desktop_app/ui/styles/main.qss").read_text())
    window.setMinimumSize(0, 0)
    window.setWindowFlag(Qt.FramelessWindowHint)
    window.setGeometry(round(PANEL / s), 0, round((W - PANEL) / s), round(H / s))
    window.show()
    panel = Panel(video["title"], video.get("tabs", False))
    panel.show()
    stage = Stage(app, window, panel)
    film = None
    failure = []

    def steps():
        nonlocal film
        stage.x("mousemove", *map(round, stage.mouse))
        # Let the app connect and load before the camera starts.
        yield from stage.until(lambda: window.org_tab._sub_tabs.count() >= 2, "organization tab")
        yield from video["prepare"](stage) if "prepare" in video else ()
        yield 1.5
        if not args.preview:
            film = subprocess.Popen(
                ["ffmpeg", "-y", "-loglevel", "error", "-f", "x11grab", "-framerate", "30",
                 "-video_size", f"{W}x{H}", "-draw_mouse", "1", "-i", os.environ["DISPLAY"],
                 "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p",
                 str(OUT / "raw.mp4")], stdin=subprocess.PIPE)
        for scene in video["scenes"]:
            if args.only and scene.__name__ not in args.only.split(","):
                continue
            yield from scene(stage)
        yield 0.5

    run = steps()

    def advance():
        try:
            wait = next(run)
        except StopIteration:
            wait = None
        except Exception:
            failure.append(traceback.format_exc())
            stage.cid = "FAILED"
            stage.still()
            wait = None
        if wait is not None:
            QTimer.singleShot(int(wait * 1000), advance)
            return
        if film:
            film.communicate(b"q")
        if failure:
            print(failure[0], file=sys.stderr)
        sys.stdout.flush()
        os._exit(1 if failure else 0)

    QTimer.singleShot(500, advance)
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    app.exec()


if __name__ == "__main__":
    main()
