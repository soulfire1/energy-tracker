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

payload = {
    "devices": sorted(devices),
    "daily": [{"device": k[0], "date": k[1], "kwh": round(v, 4)} for k, v in sorted(daily.items())],
    "rate": RATE,
    "updated": datetime.datetime.now(MEL).strftime("%a %d %b %Y, %I:%M %p"),
}
tpl = open(os.path.join(HERE, "dashboard_template.html")).read()
os.makedirs(os.path.join(HERE, "docs"), exist_ok=True)
with open(os.path.join(HERE, "docs", "index.html"), "w") as f:
    f.write(tpl.replace("__DATA__", json.dumps(payload)).replace("__LIVE_URL__", os.environ.get("LIVE_URL", "")))
print("Dashboard written:", len(payload["daily"]), "device-days")
