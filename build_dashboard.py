"""Turn data/readings.csv into docs/index.html, a dashboard you can open from any device."""
import csv, json, os, datetime
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
MEL = ZoneInfo("Australia/Melbourne")
RATE = float(os.environ.get("RATE_C_PER_KWH", "30"))  # cents per kWh, change in the workflow file

daily = {}  # (device, YYYY-MM-DD) -> kWh
hourly = {}  # YYYY-MM-DD -> device -> 24 hourly kWh (only days the tracker logged itself)
devices = set()
path = os.path.join(HERE, "data", "readings.csv")
if os.path.exists(path):
    with open(path, newline="") as f:
        for r in csv.DictReader(f):
            d = datetime.datetime.fromtimestamp(int(r["event_time_ms"]) / 1000, MEL).date().isoformat()
            devices.add(r["device"])
            daily[(r["device"], d)] = daily.get((r["device"], d), 0) + float(r["kwh"])
            h = datetime.datetime.fromtimestamp(int(r["event_time_ms"]) / 1000, MEL).hour
            hourly.setdefault(d, {}).setdefault(r["device"], [0.0] * 24)[h] += float(r["kwh"])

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

# Days people were working on site, from BuildPass sign-on/sign-off exports (dates only, no names)
worked = []
wd = os.path.join(HERE, "data", "worked_days.csv")
if os.path.exists(wd):
    with open(wd, newline="") as f:
        worked = sorted({r["date"] for r in csv.DictReader(f) if r.get("date")})

# Headcount per day from BuildPass (numbers only, no names); a day with people counts as worked
people = {}
pf = os.path.join(HERE, "data", "people.csv")
if os.path.exists(pf):
    with open(pf, newline="") as f:
        for r in csv.DictReader(f):
            people[r["date"]] = {"all": int(r["people"] or 0), "peach": int(r.get("peach_staff") or 0)}
    worked = sorted(set(worked) - set(people) | {d for d, v in people.items() if v["all"] > 0})

payload = {
    "devices": sorted(devices),
    "daily": [{"device": k[0], "date": k[1], "kwh": round(v, 4)} for k, v in sorted(daily.items())],
    "rate": RATE,
    "workedDays": worked,
    "people": people,
    "hourly": {d: {p: [round(x, 4) for x in v] for p, v in ds.items()} for d, ds in sorted(hourly.items())},
    "updated": datetime.datetime.now(MEL).strftime("%a %d %b %Y, %I:%M %p"),
}
tpl = open(os.path.join(HERE, "dashboard_template.html")).read()
# Site layout (so it can sit under peach.construction/innovator/):
#   /innovator/                  PEACH Innovator hub
#   /innovator/energy-tracker/   this tracker
#   /                            redirects to the tracker (keeps old links working)
import shutil
DOCS = os.path.join(HERE, "docs")
shutil.copytree(os.path.join(HERE, "innovator"), os.path.join(DOCS, "innovator"), dirs_exist_ok=True)
os.makedirs(os.path.join(DOCS, "innovator", "energy-tracker"), exist_ok=True)
with open(os.path.join(DOCS, "innovator", "energy-tracker", "index.html"), "w") as f:
    f.write(tpl.replace("__DATA__", json.dumps(payload)).replace("__LIVE_URL__", os.environ.get("LIVE_URL", "https://energy-live.peach-construction.workers.dev")))
with open(os.path.join(DOCS, "index.html"), "w") as f:
    f.write('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Energy Tracking</title>'
            '<meta http-equiv="refresh" content="0; url=innovator/energy-tracker/">'
            '<script>location.replace("innovator/energy-tracker/" + location.hash)</script></head>'
            '<body><a href="innovator/energy-tracker/">Energy Tracking</a></body></html>')
print("Dashboard written:", len(payload["daily"]), "device-days")
