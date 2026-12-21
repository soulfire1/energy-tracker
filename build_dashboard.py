"""Turn data/readings.csv into docs/index.html, a dashboard you can open from any device."""
import csv, json, os, datetime
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
MEL = ZoneInfo("Australia/Melbourne")
RATE = float(os.environ.get("RATE_C_PER_KWH", "30"))  # cents per kWh, change in the workflow file

daily = {}  # (device, YYYY-MM-DD) -> kWh
devices = set()
path = os.path.join(HERE, "data", "readings.csv")
if os.path.exists(path):
    with open(path, newline="") as f:
        for r in csv.DictReader(f):
            d = datetime.datetime.fromtimestamp(int(r["event_time_ms"]) / 1000, MEL).date().isoformat()
            devices.add(r["device"])
            daily[(r["device"], d)] = daily.get((r["device"], d), 0) + float(r["kwh"])

# Older days typed in from the Grid Connect app / handbook (data/history_import.csv).
# The tracker's own readings win: an imported day is added on top only for days marked as partial.
imp = os.path.join(HERE, "data", "history_import.csv")
if os.path.exists(imp):
    with open(imp, newline="") as f:
        for r in csv.DictReader(f):
            k = (r["device"], r["date"])
            devices.add(r["device"])
            if k not in daily or "already logged" in r.get("source", ""):
                daily[k] = daily.get(k, 0) + float(r["kwh"])

# People on site per day from a BuildPass sign-on export (Sign On Date, Person, Company)
people = {}
so = os.path.join(HERE, "data", "sign_ons.csv")
if os.path.exists(so):
    with open(so, newline="", encoding="utf-8-sig") as f:
        alls, peach = {}, {}
        for r in csv.DictReader(f):
            d, who = (r.get("Sign On Date") or "")[:10], (r.get("Person") or "").strip()
            if len(d) == 10 and who:
                alls.setdefault(d, set()).add(who)
                if "peach" in (r.get("Company") or "").lower():
                    peach.setdefault(d, set()).add(who)
        if alls:
            d0 = datetime.date.fromisoformat(min(alls)); d1 = datetime.date.fromisoformat(max(alls))
            while d0 <= d1:
                k = d0.isoformat(); people[k] = {"all": len(alls.get(k, ())), "peach": len(peach.get(k, ()))}; d0 += datetime.timedelta(days=1)

payload = {
    "devices": sorted(devices),
    "daily": [{"device": k[0], "date": k[1], "kwh": round(v, 4)} for k, v in sorted(daily.items())],
    "rate": RATE,
    "people": people,
    "updated": datetime.datetime.now(MEL).strftime("%a %d %b %Y, %I:%M %p"),
}
tpl = open(os.path.join(HERE, "dashboard_template.html")).read()
os.makedirs(os.path.join(HERE, "docs"), exist_ok=True)
with open(os.path.join(HERE, "docs", "index.html"), "w") as f:
    f.write(tpl.replace("__DATA__", json.dumps(payload)).replace("__LIVE_URL__", os.environ.get("LIVE_URL", "")))
print("Dashboard written:", len(payload["daily"]), "device-days")

# Copy the PEACH Innovator hub into the site at /innovator/
import shutil
shutil.copytree(os.path.join(HERE, "innovator"), os.path.join(HERE, "docs", "innovator"), dirs_exist_ok=True)
