"""
Generate fictional shipment document sets for ShipCheck: purchase order, commercial invoice,
packing list and bill of lading per shipment, plus ground truth.

Some shipments are clean; others have planted discrepancies, listed under "expectedFindings"
in ground-truth.json, so you can check the validation rules catch them.

    pip3 install reportlab
    python3 scripts/make_test_docs.py data/test-docs

All companies, people and numbers are made up.
"""
import copy
import json
import sys
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "data/test-docs")
OUT.mkdir(parents=True, exist_ok=True)
ss = getSampleStyleSheet()
small = ParagraphStyle("small", parent=ss["Normal"], fontSize=8.5, leading=11)
title = ParagraphStyle("title", parent=ss["Title"], fontSize=18, spaceAfter=4)

# Item tuple: (description, hs, qty, unit, unit_price, cartons, net_kg, gross_kg)
BASE = {
    "TEA": {
        "seller": ("Thai Nguyen Highland Tea JSC", "Lot 12, Song Cong Industrial Park, Thai Nguyen, Vietnam"),
        "buyer": ("Ibom Fresh Trading Ltd", "14 Oron Road, Uyo, Akwa Ibom State, Nigeria"),
        "invoice_no": "TNH-INV-2026-0417", "pl_no": "TNH-PL-2026-0417", "po": "IFT-PO-0093",
        "date": "2026-11-18", "date_print": "18 Nov 2026", "po_date_print": "30 Oct 2026",
        "currency": "USD", "incoterm": "CIF", "incoterm_place": "Onne Port, Nigeria", "origin": "Vietnam",
        "pol": "Hai Phong, Vietnam", "pod": "Onne, Nigeria",
        "carrier": "Blue Lotus Shipping Line", "vessel": "MV LOTUS HARMONY", "voyage": "047W",
        "bl_no": "BLSL2611HPONN04", "containers": [("BLSU4417203", "VN882301")],
        "items": [
            ("Thai Nguyen green tea, loose leaf, 500g bag", "0902.10", 1200, "BAG", 4.80, 60, 600.0, 672.0),
            ("Oolong tea, vacuum packed, 250g", "0902.30", 800, "PCS", 6.25, 40, 200.0, 236.0),
            ("Lotus-scented green tea gift box, 200g", "0902.10", 300, "BOX", 9.90, 25, 60.0, 98.5),
        ],
        "freight": 1450.00, "insurance": 85.00, "cbm": 6.8, "fmt": "us",
    },
    "ELEC": {
        "seller": ("Shenzhen Brightvolt Electronics Co., Ltd.", "Building B3, Bantian Tech Park, Longgang District, Shenzhen, China"),
        "buyer": ("Marina Gadgets Nigeria Ltd", "22 Kosoko Street, Lagos Island, Lagos, Nigeria"),
        "invoice_no": "BV-2026-11583", "pl_no": "BV-PL-11583", "po": "MGN-4471",
        "date": "2026-11-25", "date_print": "25/11/2026", "po_date_print": "02/11/2026",
        "currency": "USD", "incoterm": "FOB", "incoterm_place": "Shenzhen (Yantian)", "origin": "China",
        "pol": "Yantian, Shenzhen, China", "pod": "Apapa, Lagos, Nigeria",
        "carrier": "Pearl River Container Lines", "vessel": "MV CORAL PIONEER", "voyage": "112S",
        "bl_no": "PRCL25YTNAPP1158", "containers": [("PRCU7731045", "CN553918")],
        "items": [
            ("USB-C fast charger 20W, white", "8504.40", 3000, "PCS", 2.35, 30, 270.0, 312.0),
            ("Power bank 10000mAh, Li-ion", "8507.60", 1500, "PCS", 6.80, 50, 375.0, 431.5),
            ("Wireless earbuds TWS-210 with charging case", "8518.30", 2000, "PCS", 4.15, 40, 160.0, 198.0),
            ("USB-C to USB-C cable 1m", "8544.42", 5000, "PCS", 0.42, 25, 150.0, 171.0),
        ],
        "freight": None, "insurance": None, "cbm": 9.4, "fmt": "eu",  # European numbers: 1.234,56
    },
}


def variant(base, sid, **changes):
    s = copy.deepcopy(BASE[base])
    s["id"] = sid
    # Separate copies so a planted error on one document doesn't leak into the others.
    for doc in ("po", "inv", "pl", "bl"):
        s[f"{doc}_items"] = copy.deepcopy(s["items"])
    s["expected"] = []
    for k, v in changes.items():
        s[k] = v
    return s


def set_item(items, i, **kw):
    fields = ["desc", "hs", "qty", "unit", "price", "ctn", "net", "gross"]
    row = list(items[i])
    for k, v in kw.items():
        row[fields.index(k)] = v
    items[i] = tuple(row)


SHIPMENTS = []

# 1–2: clean sets — expect no errors or warnings.
SHIPMENTS.append(variant("TEA", "SC-TEA-01"))
SHIPMENTS.append(variant("ELEC", "SC-ELEC-01"))

# 3: tea with three planted errors.
s = variant("TEA", "SC-TEA-02", invoice_no="TNH-INV-2026-0452", pl_no="TNH-PL-2026-0452", bl_no="BLSL2612HPONN11")
set_item(s["pl_items"], 1, qty=780)                       # packing list short-counts oolong
set_item(s["inv_items"], 0, price=5.10)                   # invoice price above PO (4.80)
s["bl_gross_override"] = 1106.5                           # carrier weight 100 kg above packing list
s["expected"] = ["INV_PL_QTY", "PO_PRICE", "PL_BL_WEIGHT"]
SHIPMENTS.append(s)

# 4: electronics with three planted errors.
s = variant("ELEC", "SC-ELEC-02", invoice_no="BV-2026-11640", pl_no="BV-PL-11640", bl_no="PRCL25YTNAPP1164")
extra = ("Bluetooth speaker BS-05, black", "8518.22", 400, "PCS", 7.20, 20, 220.0, 246.0)
s["inv_items"].append(extra)                              # invoiced (and packed) but never ordered
s["pl_items"].append(extra)
s["total_override_delta"] = 1000.00                       # invoice total off by 1,000
s["bl_consignee"] = ("Harbour Point Imports Ltd", "5 Creek Road, Apapa, Lagos, Nigeria")
s["expected"] = ["PO_LINE_NOT_ORDERED", "INV_TOTAL", "PARTY_CONSIGNEE"]
SHIPMENTS.append(s)


# ───────────────────────────── rendering helpers ─────────────────────────────

def fmtnum(v, fmt, d=2):
    s = f"{v:,.{d}f}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".") if fmt == "eu" else s


def grid(data, widths, header_bg="#e8ecf4"):
    t = Table(data, colWidths=widths, repeatRows=1)
    t.setStyle(TableStyle([
        ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor(header_bg)),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def two_parties(left_label, left, right_label, right):
    p = lambda party: Paragraph(f"<b>{party[0]}</b><br/>{party[1]}", small)
    return grid([[left_label, right_label], [p(left), p(right)]], [90 * mm, 90 * mm])


def meta(rows):
    return grid(rows, [32 * mm, 58 * mm, 32 * mm, 58 * mm], header_bg="#ffffff")


def build(path, story):
    SimpleDocTemplate(str(path), pagesize=A4, topMargin=15 * mm).build(story)


def lines_money(items):
    return [(d, h, q, u, p, round(q * p, 2)) for d, h, q, u, p, *_ in items]


# ───────────────────────────── documents ─────────────────────────────

def purchase_order(s):
    f = s["fmt"]
    lines = lines_money(s["po_items"])
    total = round(sum(a for *_, a in lines), 2)
    rows = [["#", "Description", "Qty", "Unit", f"Unit Price ({s['currency']})", f"Amount ({s['currency']})"]]
    for i, (d, _h, q, u, p, a) in enumerate(lines, 1):
        rows.append([str(i), Paragraph(d, small), fmtnum(q, f, 0), u, fmtnum(p, f), fmtnum(a, f)])
    rows.append(["", "", "", "", "TOTAL", fmtnum(total, f)])
    build(OUT / f"{s['id']}-purchase-order.pdf", [
        Paragraph("PURCHASE ORDER", title),
        two_parties("BUYER", s["buyer"], "SUPPLIER", s["seller"]), Spacer(1, 6),
        meta([["PO No.", s["po"], "PO Date", s["po_date_print"]],
              ["Terms", f"{s['incoterm']} {s['incoterm_place']}", "Currency", s["currency"]]]),
        Spacer(1, 8), grid(rows, [8 * mm, 78 * mm, 18 * mm, 14 * mm, 30 * mm, 32 * mm]),
        Spacer(1, 10), Paragraph("Please quote this PO number on all invoices and shipping documents.", small),
    ])
    return {"poNumber": s["po"], "currency": s["currency"], "incoterm": s["incoterm"],
            "lineItems": [{"description": d, "quantity": q, "unit": u, "unitPrice": p, "amount": a} for d, _h, q, u, p, a in lines],
            "total": total}


def invoice(s):
    f = s["fmt"]
    lines = lines_money(s["inv_items"])
    subtotal = round(sum(a for *_, a in lines), 2)
    total = round(subtotal + (s["freight"] or 0) + (s["insurance"] or 0) + s.get("total_override_delta", 0), 2)
    rows = [["#", "Description", "HS Code", "Qty", "Unit", f"Unit Price ({s['currency']})", f"Amount ({s['currency']})"]]
    for i, (d, h, q, u, p, a) in enumerate(lines, 1):
        rows.append([str(i), Paragraph(d, small), h, fmtnum(q, f, 0), u, fmtnum(p, f), fmtnum(a, f)])
    rows.append(["", "", "", "", "", "Subtotal", fmtnum(subtotal, f)])
    if s["freight"]:
        rows.append(["", "", "", "", "", "Freight", fmtnum(s["freight"], f)])
    if s["insurance"]:
        rows.append(["", "", "", "", "", "Insurance", fmtnum(s["insurance"], f)])
    rows.append(["", "", "", "", "", "TOTAL", fmtnum(total, f)])
    build(OUT / f"{s['id']}-invoice.pdf", [
        Paragraph("COMMERCIAL INVOICE", title),
        two_parties("SELLER / EXPORTER", s["seller"], "BUYER / IMPORTER", s["buyer"]), Spacer(1, 6),
        meta([["Invoice No.", s["invoice_no"], "Date", s["date_print"]],
              ["Buyer PO No.", s["po"], "Terms", f"{s['incoterm']} {s['incoterm_place']}"],
              ["Port of Loading", s["pol"], "Port of Discharge", s["pod"]],
              ["Country of Origin", s["origin"], "Currency", s["currency"]]]),
        Spacer(1, 8), grid(rows, [8 * mm, 62 * mm, 18 * mm, 16 * mm, 12 * mm, 30 * mm, 34 * mm]),
        Spacer(1, 10),
        Paragraph(f"We certify that this invoice is true and correct and that the goods are of {s['origin']} origin.", small),
        Spacer(1, 18), Paragraph(f"Authorised signature — {s['seller'][0]}", small),
    ])
    return {"invoiceNumber": s["invoice_no"], "invoiceDate": s["date"], "poNumber": s["po"],
            "seller": {"name": s["seller"][0]}, "buyer": {"name": s["buyer"][0]},
            "currency": s["currency"], "incoterm": s["incoterm"], "countryOfOrigin": s["origin"],
            "lineItems": [{"description": d, "hsCode": h, "quantity": q, "unit": u, "unitPrice": p, "amount": a}
                          for d, h, q, u, p, a in lines],
            "subtotal": subtotal, "freight": s["freight"], "insurance": s["insurance"], "total": total}


def packing_list(s):
    f = s["fmt"]
    items = s["pl_items"]
    tp = sum(i[5] for i in items)
    tn = round(sum(i[6] for i in items), 1)
    tg = round(sum(i[7] for i in items), 1)
    s["_pl_totals"] = (tp, tg)
    rows = [["Description", "Qty", "Unit", "Cartons", "Net Wt (KG)", "Gross Wt (KG)"]]
    for d, _h, q, u, _p, c, n, g in items:
        rows.append([Paragraph(d, small), fmtnum(q, f, 0), u, str(c), fmtnum(n, f, 1), fmtnum(g, f, 1)])
    rows.append(["TOTAL", "", "", str(tp), fmtnum(tn, f, 1), fmtnum(tg, f, 1)])
    build(OUT / f"{s['id']}-packing-list.pdf", [
        Paragraph("PACKING LIST", title),
        two_parties("SHIPPER", s["seller"], "CONSIGNEE", s["buyer"]), Spacer(1, 6),
        meta([["Packing List No.", s["pl_no"], "Date", s["date_print"]],
              ["Invoice No.", s["invoice_no"], "Total Volume", f"{fmtnum(s['cbm'], f, 1)} CBM"],
              ["Port of Loading", s["pol"], "Port of Discharge", s["pod"]]]),
        Spacer(1, 8), grid(rows, [70 * mm, 20 * mm, 14 * mm, 18 * mm, 28 * mm, 30 * mm]),
        Spacer(1, 10), Paragraph("Packing: export cartons, shipping marks as per buyer's instructions.", small),
    ])
    return {"packingListNumber": s["pl_no"], "invoiceNumber": s["invoice_no"],
            "shipper": {"name": s["seller"][0]}, "consignee": {"name": s["buyer"][0]},
            "items": [{"description": d, "quantity": q, "unit": u, "packages": c, "packageType": "CARTON",
                       "netWeight": {"value": n, "unit": "KG"}, "grossWeight": {"value": g, "unit": "KG"}}
                      for d, _h, q, u, _p, c, n, g in items],
            "totalPackages": tp, "totalNetWeight": {"value": tn, "unit": "KG"},
            "totalGrossWeight": {"value": tg, "unit": "KG"}, "totalVolumeCbm": s["cbm"]}


def bill_of_lading(s):
    f = s["fmt"]
    tp, tg = s["_pl_totals"]
    gross = s.get("bl_gross_override", tg)
    consignee = s.get("bl_consignee", s["buyer"])
    goods = "VIETNAMESE TEA" if s["id"].startswith("SC-TEA") else "CONSUMER ELECTRONICS ACCESSORIES"
    cont = "<br/>".join(f"{c} / {seal}" for c, seal in s["containers"])
    freight = "PREPAID" if s["incoterm"] in ("CIF", "CFR", "CIP", "CPT") else "COLLECT"
    build(OUT / f"{s['id']}-bill-of-lading.pdf", [
        Paragraph("BILL OF LADING", title),
        Paragraph(f"<b>{s['carrier']}</b> — for port-to-port or combined transport", small), Spacer(1, 6),
        grid([["SHIPPER", "B/L NUMBER"],
              [Paragraph(f"<b>{s['seller'][0]}</b><br/>{s['seller'][1]}", small), s["bl_no"]],
              ["CONSIGNEE", "FREIGHT"],
              [Paragraph(f"<b>{consignee[0]}</b><br/>{consignee[1]}", small), freight],
              ["NOTIFY PARTY", "DATE OF ISSUE"],
              [Paragraph("SAME AS CONSIGNEE", small), s["date_print"]]], [120 * mm, 60 * mm]),
        Spacer(1, 6),
        meta([["Vessel / Voyage", f"{s['vessel']} / {s['voyage']}", "Port of Loading", s["pol"]],
              ["Port of Discharge", s["pod"], "Place of Issue", s["pol"]]]),
        Spacer(1, 8),
        grid([["Container / Seal", "No. of Pkgs", "Description of Goods", "Gross Weight", "Measurement"],
              [Paragraph(cont, small), f"{tp} CARTONS", Paragraph(f"{goods}<br/>SAID TO CONTAIN — SHIPPER'S LOAD, STOW AND COUNT", small),
               f"{fmtnum(gross, f, 1)} KG", f"{fmtnum(s['cbm'], f, 1)} CBM"]],
             [42 * mm, 24 * mm, 58 * mm, 30 * mm, 26 * mm]),
        Spacer(1, 10),
        Paragraph("RECEIVED by the Carrier in apparent good order and condition unless otherwise stated. "
                  "Weight, measure, quantity, contents and value are as declared by the shipper and unknown to the Carrier.", small),
    ])
    return {"blNumber": s["bl_no"], "shipper": {"name": s["seller"][0]}, "consignee": {"name": consignee[0]},
            "packages": tp, "grossWeight": {"value": gross, "unit": "KG"}, "volumeCbm": s["cbm"],
            "freightTerms": freight, "portOfLoading": s["pol"], "portOfDischarge": s["pod"]}


truth = {}
for s in SHIPMENTS:
    truth[s["id"]] = {
        "expectedFindings": s["expected"],
        "documents": {
            f"{s['id']}-purchase-order.pdf": purchase_order(s),
            f"{s['id']}-invoice.pdf": invoice(s),
            f"{s['id']}-packing-list.pdf": packing_list(s),
            f"{s['id']}-bill-of-lading.pdf": bill_of_lading(s),
        },
    }
(OUT / "ground-truth.json").write_text(json.dumps(truth, indent=2))
print(f"Wrote {len(SHIPMENTS) * 4} PDFs + ground-truth.json to {OUT}/")
