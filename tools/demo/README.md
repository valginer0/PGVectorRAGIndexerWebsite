# Demo videos

The videos on `demo.html` are filmed by a script that drives the real desktop app, against
a throwaway server, with the documents of an invented firm. Nobody films or edits by hand.

**Never film real documents, a real server or a real person's name.**

## What each demo must show

`manifest.json` lists, for every chapter of every video, the text the *app* has to show.
`check_demo.py` reads the finished videos (OCR, one picture a second) and fails when

- a chapter, tab or Organization page is missing,
- the app never shows what the chapter promises, for example because a tab is empty,
- an error or a "requires a license" message is on screen at any time,
- a "jump to" button on the page points to the wrong moment,
- something the published demos promised is gone and `removed` does not say why.

CI runs it on every pull request that touches the videos (`demo videos` job).

To drop something on purpose, add it to `removed` with the reason, for example
`{"what": "team: admin", "why": "..."}`, and say so in the pull request. Reviewers get
pictures from the videos themselves, not only the diff: a diff cannot show what a video shows.

## Film again

On Linux with Docker, `ffmpeg xvfb xdotool openbox imagemagick evince tesseract-ocr fonts-inter`,
and in Python `PySide6 qtawesome xxhash PyJWT cryptography requests python-docx openpyxl python-pptx
reportlab numpy Pillow`:

    ./record.sh tour <product checkout> <work folder> --preview    # stills only, about a minute
    ./film.sh <product checkout> <work folder> tour search scans folders team
    ./check_demo.py

`film.sh` starts from an empty server for every video (`server.sh`), because the videos change
things. It deletes the demo server's volumes each time. A preview needs a server that is already
running and changes it too. If the server cannot reach huggingface.co, put the model in
`<work folder>/hf` and set `HF_HUB_OFFLINE=1`.

After filming, write the new start times into the "jump to" buttons in `demo.html`; the check
prints them. The scenes are in `scenes.py`. They stop with an error if a search does not find
the file the caption talks about.

## Known gaps

- Manage: Export Backup, Delete and Undo are not shown, because restoring fails in 2.17.4.
- Organization, SCIM: creating a user from a directory is not shown, because it fails in 2.17.4.

Show both once they are fixed and released.
