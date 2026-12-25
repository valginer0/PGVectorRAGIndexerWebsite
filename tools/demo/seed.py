#!/usr/bin/env python3
"""Fill an empty demo server with a demo team, documents, folders and history.

Runs against a throwaway server only. Needs an admin API key, created directly
in the server's container (see README.md). Prints the keys as JSON.

Usage: python3 seed.py <base url> <admin key> <documents folder> <out.json>
"""
import json
import sys
from pathlib import Path

import requests

BASE, ADMIN, DOCS, OUT = sys.argv[1:5]
V1 = BASE + "/api/v1"

TEAM = [
    ("jane.ridgeway@ridgeway.example", "Jane Ridgeway", "admin"),
    ("sam.whitlock@ridgeway.example", "Sam Whitlock", "researcher"),
    ("priya.nakamura@ridgeway.example", "Priya Nakamura", "sre"),
    ("omar.delgado@ridgeway.example", "Omar Delgado", "user"),
    ("lena.fischer@ridgeway.example", "Lena Fischer", "support"),
]
TYPES = {"Policies": "policy", "Operations": "runbook", "Meetings": "minutes", "HR": "hr",
         "Clients": "client file", "Finance": "finance", "Scans": "scan"}
# Folders the server keeps up to date, and how often it scans them.
FOLDERS = [("Policies", "0 0 * * *"), ("Clients", "0 */6 * * *"), ("Operations", "0 * * * *")]
GROUPS = [("Partners", "admin"), ("IT Operations", "sre"), ("Case Workers", "user")]
CLIENT = {"client_id": "ridgeway-office-pc", "display_name": "Office PC"}  # also in record.py
PRIVATE = "Finance/budget_2027.xlsx"  # Jane's; Omar must not find it


def call(method, path, key=ADMIN, **kw):
    r = requests.request(method, V1 + path, headers={"X-API-Key": key}, timeout=300, **kw)
    if r.status_code >= 300:
        raise SystemExit(f"{method} {path}: {r.status_code} {r.text[:400]}")
    return r.json() if r.content else {}


def main():
    keys = {}
    for email, name, role in TEAM:
        key = call("POST", "/keys", params={"name": f"{name} (desktop)"})
        first = "user" if role == "support" else role
        person = call("POST", "/users", json={"email": email, "display_name": name, "role": first,
                                              "api_key_id": key["id"]})
        if first != role:  # so that the activity log has a role change
            call("PUT", f"/users/{person['id']}", json={"role": role})
        keys[email.split(".")[0]] = key["key"]

    # Everything except Scans: that folder is indexed on camera.
    root = Path(DOCS)
    owners = [keys["jane"], keys["sam"], keys["priya"]]
    n = 0
    for i, p in enumerate(sorted(root.rglob("*"))):
        top = p.relative_to(root).parts[0]
        if not p.is_file() or top == "Scans":
            continue
        with p.open("rb") as fh:
            owner = keys["jane"] if top == "Finance" else owners[i % 3]
            call("POST", "/upload-and-index", key=owner, files={"file": (p.name, fh)},
                 data={"custom_source_uri": str(p), "document_type": TYPES[top]})
        n += 1

    for doc in call("GET", "/documents")["items"]:
        if doc["source_uri"].endswith(PRIVATE):
            call("PUT", f"/documents/{doc['document_id']}/visibility", key=keys["jane"],
                 json={"visibility": "private"})
            break
    else:
        raise SystemExit(f"{PRIVATE} not found")

    call("POST", "/clients/register", key=keys["jane"], json=CLIENT)
    for name, cron in FOLDERS:
        folder = call("POST", "/watched-folders", key=keys["jane"],
                      json={"folder_path": str(root / name), "schedule_cron": cron, **CLIENT})
        call("POST", f"/watched-folders/{folder['id']}/scan", key=keys["jane"], json=CLIENT)

    for name, role in GROUPS:
        call("POST", "/scim-groups", json={"display_name": name, "role_name": role})
    call("POST", "/retention/run", json={})

    Path(OUT).write_text(json.dumps(keys))
    print(f"{len(keys)} people, {n} documents")


if __name__ == "__main__":
    main()
