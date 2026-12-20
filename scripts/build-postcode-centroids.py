#!/usr/bin/env python3
"""Bouwt src/lib/data/postcode-centroids.json uit de open postcodelijsten van GeoNames.

Bron: https://download.geonames.org/export/zip/BE.zip en NL.zip (GeoNames Postal Code dataset,
Creative Commons Attribution 4.0, https://creativecommons.org/licenses/by/4.0/ — vermeld GeoNames als bron).
Gebruik: python3 scripts/build-postcode-centroids.py <map met BE.txt en NL.txt>

Alleen plaatsnaam + middelpunt per postcode; geen straten of adressen. Rijen buiten het land worden geweigerd.
"""
import csv, json, sys, unicodedata, re, pathlib

BOX = {"BE": (49.45, 51.55, 2.5, 6.45), "NL": (50.7, 53.6, 3.3, 7.25)}

def norm(s):
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()

src = pathlib.Path(sys.argv[1])
out = {}
for cc in ("BE", "NL"):
    codes, dropped = {}, 0
    for r in csv.reader(open(src / f"{cc}.txt", encoding="utf8"), delimiter="\t"):
        code, name, lat, lon = r[1].strip(), norm(r[2]), float(r[9]), float(r[10])
        a, b, c, d = BOX[cc]
        if not re.fullmatch(r"\d{4}", code) or not name or not (a <= lat <= b and c <= lon <= d):
            dropped += 1
            continue
        rows = codes.setdefault(code, [])
        if all(x[0] != name for x in rows):
            rows.append([name, round(lat, 4), round(lon, 4)])
    out[cc] = {k: sorted(v) for k, v in sorted(codes.items())}
    print(cc, len(codes), "postcodes,", dropped, "rijen geweigerd", file=sys.stderr)
dst = pathlib.Path(__file__).resolve().parent.parent / "src/lib/data/postcode-centroids.json"
dst.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=True) + "\n")
