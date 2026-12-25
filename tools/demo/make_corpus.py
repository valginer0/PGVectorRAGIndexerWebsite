#!/usr/bin/env python3
"""Write the demo document set: Ridgeway Partners, a fictional accountancy firm.

Every person, client, number and address here is invented. Demo videos and
screenshots are recorded against this set only, never against real documents.

Usage: python3 make_corpus.py <output folder>
"""
import sys
from pathlib import Path

from docx import Document
from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pptx import Presentation
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf"

TEXT = {
    "Policies/records_retention.md": """# Records Retention Policy

Owner: Operations. Effective 1 March 2026. Reviewed every year.

| Record type | Held for | Then |
|---|---|---|
| Client engagement files | 7 years from engagement close | Secure destruction |
| Tax working papers | 7 years from filing date | Secure destruction |
| Payroll records | 6 years from year end | Secure destruction |
| Company statutory records | Permanent | Kept indefinitely |

A partner signs the destruction log before any engagement file is shredded or erased.
Files under a legal hold are never destroyed until the hold is lifted.
""",
    "Policies/information_security.md": """# Information Security Policy

Client documents stay on systems the firm controls. Staff must not paste or upload
client material to public AI chat services, including for summarising or searching.
Where such a capability is needed, use the firm's own on-premises document search.

## Personal devices
Work email may be read on a personal phone only after it is enrolled in device management
and protected by a six-digit code. Lost devices are reported to the IT desk within one hour.

## Passwords
Every account uses multi-factor sign-in. Shared passwords are not allowed.
""",
    "Policies/client_money.md": """# Client Money Handling

Client money is held in a separate trust account, never in the operating account.
Two partners approve every withdrawal above $5,000. The trust account is reconciled
on the first business day of each month by someone who cannot approve withdrawals.
""",
    "Policies/remote_working.md": """# Remote Working

Staff may work from home up to three days a week. Paper files do not leave the office.
Screens are locked whenever a device is unattended, and client calls are taken in private.
""",
    "Operations/runbook_backup_restore.md": """# Runbook: Backup and Restore

The document server is backed up every night at 01:30 to the storage unit in room 2.
A second copy goes to the encrypted disk that Operations swaps each Friday.

To restore: stop the service, load the most recent good backup, start the service, then
open three documents from different clients to confirm that they are readable.
A full restore was last rehearsed on 14 October 2026 and took 38 minutes.
""",
    "Operations/runbook_incident_response.md": """# Runbook: Service Incidents

1. Record the time the problem was noticed and who noticed it.
2. If the client portal is unavailable for more than 30 minutes, the duty partner notifies
   affected clients by phone, and again when service returns.
3. Within two business days, write a short review: cause, effect and what will change.
""",
    "Operations/office_opening_checklist.txt": """Office opening checklist

Turn off the alarm. Check the server room temperature (below 24 C).
Unlock the client meeting rooms. Collect the post and scan it before 10:00.
""",
    "Meetings/2026-11-10_operations.md": """# Operations Meeting, 10 November 2026

Present: J. Ridgeway, P. Nakamura, S. Whitlock

- Scanning of the 2019 paper archive is finished: 412 folders, all searchable.
- P. Nakamura will renew the storage unit's support contract before 15 December.
- New starters will get their document server account on day one.
""",
    "Meetings/2026-11-24_partners.md": """# Partners' Meeting, 24 November 2026

- The Harbour Lane audit is ahead of schedule. Fieldwork closes on 11 December.
- Fees for fixed-price engagements rise by 4 percent from 1 January 2027.
- Decision: no client files in public AI tools. The information security policy stands.
""",
    "HR/onboarding_new_starter.md": """# New Starter Guide

Day one: collect your badge and laptop, sign the confidentiality agreement and set up
multi-factor sign-in. Your manager requests your document server account in advance.

Week one: read the information security and records retention policies, then shadow
one client meeting. Annual leave is booked in the HR calendar, 25 days a year.
""",
    "Clients/Harbour Lane Bakery/file_note_RW-2026-0187.md": """# File Note: Matter RW-2026-0187

Date: 3 November 2026. Present: J. Ridgeway, A. Okonjo (Harbour Lane Bakery)

The client plans to open a second shop in spring and asked whether the new ovens can be
written off in the first year. We will model the effect on the 2026 return.
""",
    "Clients/Tamarind Freight/email_customs_query.txt": """From: L. Moreau (Tamarind Freight)
To: S. Whitlock (Ridgeway Partners)
Date: 17 November 2026
Subject: Customs bond

Our carrier says the customs bond expires on 31 January 2027. Can you confirm which
entity signed it, and whether the renewal needs new accounts?
""",
    "Clients/Tamarind Freight/file_note_RW-2026-0203.md": """# File Note: Matter RW-2026-0203

Tamarind Freight wants to move its year end from June to December. The change needs a
short-period return covering July to December 2026.
""",
}


def docx(path, title, paragraphs):
    doc = Document()
    doc.add_heading(title, 1)
    for p in paragraphs:
        doc.add_paragraph(p)
    doc.save(path)


def pdf(path, title, paragraphs):
    styles = getSampleStyleSheet()
    flow = [Paragraph(title, styles["Title"]), Spacer(1, 12)]
    for p in paragraphs:
        flow += [Paragraph(p, styles["BodyText"]), Spacer(1, 8)]
    SimpleDocTemplate(str(path), pagesize=LETTER, title=title).build(flow)


def xlsx(path, title, rows):
    wb = Workbook()
    ws = wb.active
    ws.title = title
    for row in rows:
        ws.append(row)
    wb.save(path)


def pptx(path, slides):
    deck = Presentation()
    for title, lines in slides:
        s = deck.slides.add_slide(deck.slide_layouts[1])
        s.shapes.title.text = title
        s.placeholders[1].text = "\n".join(lines)
    deck.save(path)


def scanned_pdf(path, lines):
    """A page that is only a picture, like the output of an office scanner."""
    page = Image.new("L", (1275, 1650), 247)
    d = ImageDraw.Draw(page)
    y = 150
    for i, line in enumerate(lines):
        size = 40 if i == 0 else 27
        d.text((130, y), line, font=ImageFont.truetype(FONT, size), fill=35)
        y += 84 if i == 0 else 50
    page = page.rotate(0.6, fillcolor=247).filter(ImageFilter.GaussianBlur(0.6))
    page.save(path, "PDF", resolution=150)


def main(out):
    root = Path(out)
    for rel, body in TEXT.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body, encoding="utf-8")
    for d in ("Finance", "Scans", "HR", "Clients/Harbour Lane Bakery", "Clients/Tamarind Freight"):
        (root / d).mkdir(parents=True, exist_ok=True)

    docx(root / "Clients/Harbour Lane Bakery/engagement_letter.docx",
         "Engagement Letter: Harbour Lane Bakery", [
             "Matter RW-2026-0187. Ridgeway Partners will prepare the 2026 accounts and tax return.",
             "The fixed fee is $6,400, payable in two parts: on signing and on delivery.",
             "Either side may end this engagement with 30 days' written notice.",
         ])
    docx(root / "HR/annual_leave_policy.docx", "Annual Leave", [
        "Everyone has 25 days of paid leave a year, plus public holidays.",
        "Up to five unused days carry over and must be taken by 31 March.",
    ])
    pdf(root / "Clients/Tamarind Freight/customs_bond_2026.pdf", "Customs Bond Summary", [
        "Principal: Tamarind Freight Holdings LLC. Bond number TF-88213.",
        "The bond was signed by Tamarind Freight Holdings LLC, not by the operating company.",
        "It expires on 31 January 2027. Renewal requires accounts for the last full year.",
    ])
    pdf(root / "Finance/audit_plan_harbour_lane.pdf", "Audit Plan: Harbour Lane Bakery", [
        "Fieldwork runs from 30 November to 11 December 2026.",
        "Main risks: cash sales at the counter, stock counts and the new equipment lease.",
    ])
    xlsx(root / "Finance/budget_2027.xlsx", "Budget 2027", [
        ["Item", "Budget (USD)", "Note"],
        ["Software and licenses", 18400, "Document server license is a one-time purchase"],
        ["Staff training", 9500, "Includes two professional exams"],
        ["Office lease", 61200, "Lease ends 30 September 2028"],
        ["Hardware", 12750, "Replace four laptops and one scanner"],
    ])
    xlsx(root / "Finance/invoices_november.xlsx", "Invoices", [
        ["Invoice", "Client", "Amount (USD)", "Due", "Status"],
        ["2026-0187-02", "Harbour Lane Bakery", 3200, "2026-12-10", "Sent"],
        ["2026-0203-01", "Tamarind Freight", 1850, "2026-12-14", "Paid"],
    ])
    pptx(root / "HR/security_training.pptx", [
        ("Security training", ["For all staff, once a year"]),
        ("Suspicious email", ["Do not open the attachment", "Forward it to the IT desk",
                              "Phone the sender on a number you already know"]),
    ])
    scanned_pdf(root / "Scans/equipment_lease_signed.pdf", [
        "EQUIPMENT LEASE AGREEMENT", "Lessee: Harbour Lane Bakery",
        "Equipment: two deck ovens, serial HB-4471 and HB-4472", "",
        "The monthly payment is $1,280 for 48 months.",
        "At the end of the term the lessee may buy the",
        "ovens for one final payment of $2,500.", "",
        "Repairs are the responsibility of the lessor.", "",
        "Signed 9 October 2026",
    ])
    scanned_pdf(root / "Scans/fire_inspection_2026.pdf", [
        "FIRE SAFETY INSPECTION", "Premises: Ridgeway Partners, second floor", "",
        "Extinguishers checked and in date.",
        "The rear stairwell door does not close fully.",
        "Repair the door closer before 20 December 2026.", "",
        "Next inspection due: November 2027",
    ])
    print(f"{sum(p.is_file() for p in root.rglob('*'))} files in {root}")


if __name__ == "__main__":
    main(sys.argv[1])
