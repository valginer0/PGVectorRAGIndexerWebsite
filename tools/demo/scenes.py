"""What happens in each demo. manifest.json says what each one must show."""
from PySide6.QtCore import QPoint, QRect

# -- helpers ---------------------------------------------------------------
def pick_folder(s, name):
    """Click a folder in the open folder dialog, which starts in the firm's documents."""
    from PySide6.QtWidgets import QFileDialog, QTreeView
    yield from s.until(lambda: isinstance(s.dialog(), QFileDialog), "folder dialog")
    view = s.dialog().findChild(QTreeView, "treeView")

    def row():
        m, root = view.model(), view.rootIndex()
        return next((m.index(r, 0, root) for r in range(m.rowCount(root))
                     if m.index(r, 0, root).data() == name), None)
    yield from s.until(lambda: row() is not None, f"{name} in the folder dialog")
    yield 0.6
    r = view.visualRect(row())
    yield from s.click(QRect(view.viewport().mapToGlobal(r.topLeft()), r.size()), at=(0.3, 0.5))
    yield 0.4
    yield from s.click(s.button("Choose"))


def widen(s):
    """Make the file name column wide enough to read, as a user would by dragging it."""
    # The server ignores Min Score (2.17.4), so do not show a limit that the results break.
    s.win.search_tab.min_score_spin.setValue(0)
    t = s.win.search_tab.results_table
    for col, w in enumerate((70, 90, 330, 60)):
        t.setColumnWidth(col, w)


def search(s, text):
    t = s.win.search_tab
    yield from s.click(t.query_input, at=(0.3, 0.5))
    yield from s.key("ctrl+a")
    yield from s.type(text)
    yield from run_search(s)


def run_search(s):
    t = s.win.search_tab
    yield from s.click(t.search_btn)
    yield from s.until(lambda: t.search_worker is None or not t.search_worker.isRunning(), "search")
    t.results_table.setCurrentItem(None)  # a row selected earlier is hard to read
    yield 0.3


def file_of(s, row):
    return s.win.search_tab.results_table.item(row, 2).text()


def expect(ok, what):
    if not ok:
        raise AssertionError(what)


def close_viewer(s):
    import subprocess
    subprocess.Popen(["pkill", "-x", "evince"])
    subprocess.Popen(["pkill", "-f", "bin/textview"])
    yield 0.6


def open_viewer(s):
    """Wait for the document window. record.sh gives it its place over the app."""
    yield 2


def tree_index(s, *names):
    m = s.win.documents_tab._tree_model
    parent = s.win.documents_tab._doc_tree.rootIndex()
    for n in names:
        for r in range(m.rowCount(parent)):
            i = m.index(r, 0, parent)
            if m.node_for_index(i).name == n:
                parent = i
                break
        else:
            raise LookupError(n)
    return parent


def tree_rect(s, *names):
    v = s.win.documents_tab._doc_tree
    r = v.visualRect(tree_index(s, *names))
    return QRect(v.viewport().mapToGlobal(r.topLeft()), r.size())


def open_branch(s, *names):
    v, m = s.win.documents_tab._doc_tree, s.win.documents_tab._tree_model
    i = tree_index(s, *names)
    r = tree_rect(s, *names)
    yield from s.click(QPoint(r.x() - 9, r.center().y()))
    if not v.isExpanded(tree_index(s, *names)):
        v.expand(i)
    yield from s.until(lambda: m.rowCount(tree_index(s, *names)) > 0, f"{names} loaded")
    yield 0.4


# -- the long demo ---------------------------------------------------------
def intro(s):
    s.chapter("intro", "Private search for your team's documents", None)
    yield from s.say("Your files and the search index stay on a computer you control. "
                     "This is the real app, with an invented accountancy firm's documents.", 5.5)
    yield from s.say("We will go through all nine tabs.", 2.5)


def upload(s):
    s.chapter("upload", "Upload", "Upload")
    t = s.win.upload_tab
    yield from s.say("Choose a folder. These two files are scans: pictures of paper, with no text in them.")
    yield from s.click(t.select_folder_btn)
    yield from pick_folder(s, "Scans")
    yield from s.until(lambda: s.dialog() and s.dialog().windowTitle() == "Folder Indexing", "index dialog")
    yield from s.say("RagVault counts the files it can read before it starts. Here, two PDFs.", 3)
    yield from s.click(s.dialog().index_btn)
    yield from s.say("Give them a type, so you can filter by it later.", 1)
    yield from s.click(t.document_type_combo, at=(0.3, 0.5))
    yield from s.key("ctrl+a")
    yield from s.type("scan")
    yield from s.click(t.upload_btn)
    yield from s.say("It reads the words out of the pictures (OCR) and indexes them.", 3)
    yield from s.until(lambda: t.upload_worker is None, "upload", 90)
    expect(t.success_count == 2 and t.failure_count == 0, t.log_text.toPlainText())
    s.mark(t.stats_label)
    yield from s.say("Done. Both scans can now be searched.", 3)
    s.unmark()


def search_tab(s):
    t = s.win.search_tab
    yield from s.tab("Search", "search", "Search", "Search")
    yield from s.say("Ask in your own words. You don't need to know the file name or the exact wording.", 3.5)
    widen(s)
    yield from search(s, "how long do we keep client records before destroying them")
    expect("records_retention.md" in file_of(s, 0), file_of(s, 0))
    s.mark(s.rows(t.results_table, 0, 0))
    yield from s.say("The retention policy comes first, with the passage that answers: 7 years.")
    s.unmark()
    yield from s.say("Now something that is only in a scan.", 2)
    yield from search(s, "how much does the oven lease cost each month")
    expect("equipment_lease_signed.pdf" in file_of(s, 0), file_of(s, 0))
    s.mark(s.rows(t.results_table, 0, 0))
    yield from s.say("Found, although the file is a picture.", 2.6)
    s.unmark()
    yield from s.say("Click the file name to open the original.", 1.6)
    yield from s.click(s.cell(t.results_table, 0, 2))
    yield from open_viewer(s)
    yield 3
    yield from close_viewer(s)


def documents(s):
    t = s.win.documents_tab
    t.refresh_btn.click()  # the totals were loaded before the scans were added
    yield 1.2
    yield from s.tab("Documents", "documents", "Documents", "Documents")
    yield from s.until(lambda: t._tree_model.rowCount() > 0, "tree")
    yield from open_tree(s)
    yield from s.say("Everything that is indexed, in the same folders as on disk.")
    yield from open_branch(s, *BASE, "Finance")
    yield from s.click(tree_rect(s, *BASE, "Finance", "budget_2027.xlsx"), button=3)
    yield from s.say("Right-click a file to open it, index it again, or make it private.", 4.5)
    yield from s.key("Escape")


BASE = ["srv", "RidgewayPartners"]


def open_tree(s):
    for i in range(len(BASE)):
        if not s.win.documents_tab._doc_tree.isExpanded(tree_index(s, *BASE[:i + 1])):
            yield from open_branch(s, *BASE[:i + 1])


def recent(s):
    yield from s.tab("Recent", "recent", "Recent", "Recent")
    t = s.win.recent_tab
    s.mark(s.rows(t.table, 0, t.table.rowCount() - 1))
    yield from s.say("Files you open from RagVault are queued here. If you edited one, click Reindex Queued to bring the index up to date.")
    s.unmark()
    yield from s.click(t.process_button)
    yield 0.8
    yield from s.say("The lease has been indexed again.", 2.8)


def health(s):
    t = s.win.health_tab
    yield from s.tab("Health", "health", "Health", "Health")
    yield from s.until(lambda: t._runs_table.rowCount() > 3, "runs")
    yield from s.say("Did everything get indexed? Totals at the top, then every run with its result.")
    yield from s.click(s.cell(t._runs_table, 0, 1))
    yield from s.say("Select a run to see its errors. This one has none.", 3)


def folders(s):
    t = s.win.watched_folders_tab
    yield from s.tab("Folders", "folders", "Folders", "Folders")
    yield from s.until(lambda: t._table.rowCount() >= 3, "folders")
    yield from s.click(t._scheduler_btn)
    yield from s.say("Start the scheduler, and RagVault rescans each folder on its own schedule.")
    n = t._table.rowCount()
    yield from s.click(t._add_btn)
    yield from pick_folder(s, "Meetings")
    yield from s.until(lambda: t._table.rowCount() > n, "folder added")
    row = next(r for r in range(t._table.rowCount())
               if any(t._table.item(r, c) and "Meetings" in t._table.item(r, c).text()
                      for c in range(t._table.columnCount())))
    yield from s.click(s.cell(t._table, row, 0))
    yield from s.say("The Meetings folder is added. No need to wait for the schedule: click Scan Now.", 3.6)
    yield from s.click(t._scan_now_btn)
    yield from s.until(lambda: s.dialog() is not None, "scan result")
    yield 1.2
    yield from scan_done(s, "The scan is complete.")


def scan_done(s, text):
    """Close the scan's result and wait until the list shows it too."""
    t = s.win.watched_folders_tab._table
    yield from s.click(s.button("OK"))
    row = lambda: next([t.item(r, c).text() for c in range(t.columnCount()) if t.item(r, c)]  # noqa: E731
                       for r in range(t.rowCount()) if "Meetings" in t.item(r, 0).text())
    yield from s.until(lambda: "Completed" in row(), "scan in the list")
    t.setCurrentItem(None)
    s.mark(s.rows(t, t.rowCount() - 1, t.rowCount() - 1))
    yield from s.say(text, 2.6)
    s.unmark()


def manage(s):
    t = s.win.manage_tab
    yield from s.tab("Manage", "manage", "Manage", "Manage")
    yield from s.say("Tidy up many documents at once. Choose which ones: here, all meeting minutes.")
    i = t.type_combo.findText("minutes")
    expect(i >= 0, "type minutes is missing")
    yield from s.click(t.type_combo, at=(0.985, 0.5))
    yield from choose(s, t.type_combo, i)
    expect(t.type_combo.currentText() == "minutes", f"type is {t.type_combo.currentText()!r}")
    yield from s.click(t.preview_btn)
    yield from s.until(lambda: t.results_table.isVisible(), "preview")
    s.mark(t.results_table)
    yield from s.say("The preview found two matching documents. Nothing has been deleted.", 4.2)
    s.unmark()
    # Not shown: Export Backup, Delete and Undo. Restoring fails in 2.17.4
    # (LanceDB gets the embeddings as text), so the demo must not promise it.


def choose(s, combo, i):
    """Pick an entry of an open drop-down list."""
    v = combo.view()
    yield 0.5
    r = v.visualRect(combo.model().index(i, combo.modelColumn()))
    yield from s.click(QRect(v.viewport().mapToGlobal(r.topLeft()), r.size()))


def organization(s):
    o = s.win.org_tab
    o._refresh_btn.click()
    yield 1.2
    yield from s.tab("Organization", "org-overview", "Organization", "Organization")
    yield from s.say("For teams: who can do what, and a record of what was done. It needs a Team license.")

    p = o._users_roles
    yield from s.subtab("Users & Roles", "org-users", "Organization: people and roles", "Organization")
    yield from s.say("Everyone has their own account and a role.", 2.8)
    yield from s.click(s.cell(p._roles_table, 1, 0))
    yield from s.say("Select a role to see what it allows.", 3)

    yield from s.subtab("Permissions", "org-permissions", "Organization: permissions", "Organization")
    yield from s.say("Every permission a role can be given, from reading documents to managing keys.", 6.5)

    yield from s.subtab("API Keys", "org-keys", "Organization: access keys", "Organization")
    yield from s.say("Each person or program connects with its own key.", 3)
    yield from s.click(s.cell(o._api_keys._table, 2, 0), button=3)
    yield from s.say("If someone leaves or loses a laptop, you can revoke only that key.", 4.2)
    yield from s.key("Escape")

    yield from s.subtab("Licenses", "org-licenses", "Organization: licenses", "Organization")
    s.mark(s.rows(o._licenses._table, 0, 0))
    yield from s.say("Your license, how many people it covers, and when it ends.", 5.5)
    s.unmark()

    yield from s.subtab("Retention", "org-retention", "Organization: retention", "Organization")
    yield from s.say("How long activity, removed files and indexing history are kept before they are cleaned up.", 6.5)

    yield from s.subtab("Activity", "org-activity", "Organization: activity log", "Organization")
    yield 1.2
    s.mark(o._activity._export_btn, pad=9)
    yield from s.say("New people, changes to their accounts, documents made private: each with its time. Export it for an audit.", 6)
    s.unmark()

    yield from s.subtab("SCIM", "org-scim", "Organization: company directory", "Organization")
    groups = o._scim._groups_table
    row = next(r for r in range(groups.rowCount()) if groups.item(r, 0).text() == "Case Workers")
    s.mark(s.rows(groups, row, row))
    yield from s.say("Match the groups in your company's directory to roles. Here, the Case Workers group gets the user role.", 6.5)
    s.unmark()


def settings(s):
    t = s.win.settings_tab
    t.load_statistics()
    yield 1.2
    yield from s.tab("Settings", "settings", "Settings", "Settings")
    yield from s.say("Run everything on this computer, or connect to your team's server, as here.", 4.2)
    yield from s.say("Your license and the size of the index are here too.", 3)


def outro(s):
    s.chapter("outro", "That is every tab", None)
    yield from s.say("RagVault runs on Windows, macOS and Linux. Try it at www.ragvault.net", 5)


# -- short demo: search ------------------------------------------------------
def q_meaning(s):
    s.chapter("meaning", "Ask in your own words")
    yield from s.tab("Search")
    widen(s)
    yield from s.say("The firm's policy speaks of \"public AI chat services\". Ask about ChatGPT anyway.", 3.8)
    yield from search(s, "can I put a client file into ChatGPT to summarise it")
    expect("information_security.md" in file_of(s, 0), file_of(s, 0))
    t = s.win.search_tab.results_table
    s.mark(s.rows(t, 0, 0))
    yield from s.say("The information security policy comes first.", 2.8)
    s.unmark()
    yield from s.click(s.cell(t, 0, 4), double=True)
    yield from s.until(lambda: s.dialog() is not None, "full passage")
    from PySide6.QtWidgets import QPushButton
    s.held = s.dialog()
    more = next(b for b in s.held.findChildren(QPushButton) if "Details" in b.text())
    yield from s.click(more)
    yield from s.say("Double-click a result, then Show Details, to read the whole passage.", 5)
    yield from s.click(s.button("OK"))


def q_exact(s):
    s.chapter("exact", "Or look up a name")
    yield from search(s, "Okonjo")
    t = s.win.search_tab.results_table
    expect("RW-2026-0187" in file_of(s, 0), file_of(s, 0))
    s.mark(s.rows(t, 0, 0))
    yield from s.say("A client's name finds the note of the meeting with them.", 3.4)
    s.unmark()


SCOPE_QUESTION = "what did the client ask us"


def q_scope(s):
    s.chapter("scope", "Search only some folders")
    t = s.win.search_tab
    yield from search(s, SCOPE_QUESTION)
    expect("/Clients/" not in file_of(s, 0), "the question no longer needs a folder")
    s.mark(s.rows(t.results_table, 0, 0))
    yield from s.say("This question is too general: an internal policy comes first, not a client file.", 3.6)
    s.unmark()
    yield from s.tab("Documents")
    yield from s.say("Right-click a folder in Documents to search only inside it.", 1)
    yield from s.until(lambda: s.win.documents_tab._tree_model.rowCount() > 0, "tree")
    yield from open_tree(s)
    yield from s.click(tree_rect(s, *BASE, "Clients"), at=(0.2, 0.5), button=3)
    yield 1.4
    yield from s.menu("Search in This Folder")
    yield 0.6
    if s.win.tabs.currentWidget() is not t:
        yield from s.tab("Search")
    expect(t.scope_filters(), "no scope set")
    yield from s.say("The folder is set. Search again.", 0.3)
    yield from run_search(s)
    expect(t.results_table.rowCount() > 0, "no results in scope")
    expect(all("/Clients/" in file_of(s, i) for i in range(t.results_table.rowCount())), "result outside the folder")
    s.mark(s.rows(t.results_table, 0, 0))
    yield from s.say("Now only client files are searched, and the client's request comes up.", 5)
    s.unmark()


# -- short demo: scans -------------------------------------------------------
def scan_file(s):
    s.chapter("paper", "A scan is only a picture")
    import subprocess
    subprocess.Popen(["xdg-open", "/srv/RidgewayPartners/Scans/fire_inspection_2026.pdf"])
    yield from s.say("This fire inspection was scanned from paper. The file holds a picture and no text to search.", 1)
    yield from open_viewer(s)
    yield 3.5
    yield from close_viewer(s)


def scan_search(s):
    yield from s.tab("Search", "scan-search", "Now search it")
    widen(s)
    yield from search(s, "what did the fire inspector ask us to fix")
    expect("fire_inspection_2026.pdf" in file_of(s, 0), file_of(s, 0))
    t = s.win.search_tab.results_table
    s.mark(s.rows(t, 0, 0))
    yield from s.say("The scanned inspection comes up first.", 3)
    s.unmark()
    yield from s.say("Open the original to read the rest: the door closer must be repaired before 20 December.", 1.6)
    yield from s.click(s.cell(t, 0, 2))
    yield from open_viewer(s)
    yield 4
    yield from close_viewer(s)


# -- short demo: folders -----------------------------------------------------
NOTE = "/srv/RidgewayPartners/Meetings/2026-12-08_year_end.md"


def folder_new(s):
    s.chapter("arrives", "A new file arrives")
    t = s.win.watched_folders_tab
    yield from s.tab("Folders")
    yield from s.until(lambda: t._table.rowCount() >= 3, "folders")
    n = t._table.rowCount()
    yield from s.say("The firm saves its meeting notes in one folder. Tell RagVault to watch it.", 3.4)
    yield from s.click(t._add_btn)
    yield from pick_folder(s, "Meetings")
    yield from s.until(lambda: t._table.rowCount() > n, "folder added")
    with open(NOTE, "w") as f:
        f.write("# Year-End Planning, 8 December 2026\n\nPresent: J. Ridgeway, S. Whitlock, P. Nakamura\n\n"
                "The office closes at noon on 23 December and reopens on 4 January 2027.\n"
                "Urgent client calls during the break go to Sam Whitlock.\n")
    yield from s.say("Later, someone saves the notes of a new meeting in that folder.", 1)
    import subprocess
    subprocess.Popen(["xdg-open", NOTE])
    yield from open_viewer(s)
    yield 4
    yield from close_viewer(s)


def folder_schedule(s):
    s.chapter("schedule", "Keep the folder indexed")
    t = s.win.watched_folders_tab
    row = next(r for r in range(t._table.rowCount())
               if any(t._table.item(r, c) and "Meetings" in t._table.item(r, c).text()
                      for c in range(t._table.columnCount())))
    yield from s.say("Choose how often RagVault looks for new and changed files.", 1.4)
    yield from s.click(s.cell(t._table, row, 0))
    yield from s.click(t._schedule_combo)
    yield from choose(s, t._schedule_combo, 0)
    yield 0.4
    yield from s.click(t._scheduler_btn)
    s.mark(t._scheduler_btn)
    yield from s.say("With the scheduler on, this folder will be scanned every hour.", 3.4)
    s.unmark()
    row = next(r for r in range(t._table.rowCount())
               if any(t._table.item(r, c) and "Meetings" in t._table.item(r, c).text()
                      for c in range(t._table.columnCount())))
    yield from s.click(s.cell(t._table, row, 0))
    yield from s.say("To index the new notes right away, click Scan Now.", 2)
    yield from s.click(t._scan_now_btn)
    yield from s.until(lambda: s.dialog() is not None, "scan result")
    yield 1.8
    yield from scan_done(s, "The new notes are indexed.")


def folder_found(s):
    yield from s.tab("Search", "found", "And it can be searched")
    widen(s)
    yield from search(s, "when does the office close for the holidays")
    expect("year_end" in file_of(s, 0), file_of(s, 0))
    s.mark(s.rows(s.win.search_tab.results_table, 0, 0))
    yield from s.say("The new notes are the top result.", 4)
    s.unmark()


# -- short demo: team --------------------------------------------------------
AUDIT_QUESTION = "when does fieldwork start for the bakery audit"


def become(s, user):
    """Switch the app to another person's key, as on that person's computer."""
    key = s.configure(user)
    s.win.api_client.api_key = key
    s.win.settings_tab._api_key_input.setText(key)
    s.win._on_backend_settings_changed()
    t = s.win.search_tab  # on another computer, nothing has been searched yet
    t.query_input.clear()
    t.results_table.setRowCount(0)
    t.status_label.setText("Enter a query and click Search")
    label = s.win._current_user_label
    yield from s.until(lambda: user in label.text().lower(), f"signed in as {user}")
    yield 0.6


def finds_audit(s):
    t = s.win.search_tab.results_table
    return any("audit_plan" in file_of(s, i) for i in range(t.rowCount()))


def team_before(s):
    s.chapter("omar", "Omar's computer")
    s.mark(s.win._current_user_label, pad=1)
    yield from s.say("Omar works on client files. He is signed in with his own key.", 3.4)
    s.unmark()
    yield from s.tab("Search")
    widen(s)
    yield from search(s, AUDIT_QUESTION)
    expect(finds_audit(s), "Omar should find the plan first")
    s.mark(s.rows(s.win.search_tab.results_table, 0, 0))
    yield from s.say("He finds the audit plan. The partners want to keep it to themselves for now.", 4)
    s.unmark()


def team_private(s):
    s.chapter("jane", "Jane's computer")
    yield from become(s, "jane")
    s.mark(s.win._current_user_label, pad=1)
    yield from s.say("Jane is a partner and an administrator.", 2.8)
    s.unmark()
    yield from s.tab("Documents")
    yield from s.until(lambda: s.win.documents_tab._tree_model.rowCount() > 0, "tree")
    yield from open_tree(s)
    yield from open_branch(s, *BASE, "Finance")
    yield from s.click(tree_rect(s, *BASE, "Finance", "audit_plan_harbour_lane.pdf"), at=(0.3, 0.5), button=3)
    yield from s.menu("Make Private", "She makes the audit plan private.", 3)
    yield 1.6
    yield from s.tab("Search")
    yield from search(s, AUDIT_QUESTION)
    expect(finds_audit(s), "Jane should still find her plan")
    s.mark(s.rows(s.win.search_tab.results_table, 0, 0))
    yield from s.say("Jane still finds it.", 4)
    s.unmark()


def team_after(s):
    s.chapter("omar-again", "Omar's computer again")
    yield from become(s, "omar")
    s.mark(s.win._current_user_label, pad=1)
    yield from s.say("Omar asks the same question.", 1.8)
    s.unmark()
    yield from search(s, AUDIT_QUESTION)
    expect(not finds_audit(s), "Omar still finds the private plan")
    s.mark(s.win.search_tab.results_table)
    yield from s.say("Omar's search no longer shows the audit plan. Other files still come up.", 4.2)
    s.unmark()


def team_admin(s):
    yield from become(s, "jane")
    o = s.win.org_tab
    s.chapter("admin", "Who may do what")
    yield from s.tab("Organization")
    yield from s.until(lambda: o._sub_tabs.count() > 5, "organization pages")
    yield from s.subtab("Users & Roles")
    yield from s.click(s.cell(o._users_roles._roles_table, 1, 0))
    yield from s.say("Each role allows certain things. A researcher can search and add files, but not delete them.", 4.4)
    yield from s.subtab("Activity")
    s.mark(s.rows(o._activity._table, 0, 0))
    yield from s.say("The log records each change of who can see a file, with its time.", 3.6)
    s.unmark()
    yield from s.subtab("API Keys")
    yield from s.click(s.cell(o._api_keys._table, 1, 0), button=3)
    yield from s.say("When someone leaves, you can revoke just their key.", 3.8)
    yield from s.key("Escape")


def end(s):
    s.chapter("end", "Try it yourself")
    yield from s.say("RagVault is private search for your documents, on a computer you control. www.ragvault.net", 4)


VIDEOS = {
    "tour": {"title": "The complete tour", "tabs": True,
             "scenes": [intro, upload, search_tab, documents, recent, health, folders, manage,
                        organization, settings, outro]},
    "search": {"title": "Finding things", "scenes": [q_meaning, q_exact, q_scope, end]},
    "scans": {"title": "Scanned paper", "scenes": [scan_file, upload, scan_search, end]},
    "folders": {"title": "Folders that stay up to date",
                "scenes": [folder_new, folder_schedule, folder_found, end]},
    "team": {"title": "Sharing with a team", "user": "omar",
             "scenes": [team_before, team_private, team_after, team_admin, end]},
}
