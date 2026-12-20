"""Pull energy readings for the Arlec Grid Connect plugs from Tuya Cloud and save them.

Runs on a schedule (GitHub Actions). Nothing needs to stay open on your computer.
Tuya Cloud keeps each plug's 'add_ele' reports (energy used since the last report)
for about 7 days, so running at least once a day never misses data.

Settings come from environment variables (GitHub repository secrets):
  TUYA_ACCESS_ID      Access ID from the Tuya IoT Platform project
  TUYA_ACCESS_SECRET  Access Secret from the same project
  TUYA_REGION         Data centre code: us, eu, cn, in or sg (default us)
  TUYA_DEVICES        Plugs as  Name=DeviceID;Name=DeviceID
                      e.g.  Site Office=bf...;Kitchen=bf...
  ADD_ELE_SCALE       Raw add_ele value divided by this = kWh (default 1000)
"""
import csv, os, sys, datetime
import tinytuya

DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "readings.csv")
FIELDS = ["device", "event_time_ms", "local_time", "kwh"]
TZ = datetime.timezone(datetime.timedelta(hours=11))  # display only; dashboard groups by Melbourne time


def devices():
    raw = os.environ.get("TUYA_DEVICES", "").strip()
    out = []
    for part in raw.split(";"):
        if "=" in part:
            name, dev = part.split("=", 1)
            out.append((name.strip(), dev.strip()))
    if not out:
        sys.exit("TUYA_DEVICES is empty. Set it as  Name=DeviceID;Name=DeviceID")
    return out


def load_existing():
    seen, rows = set(), []
    if os.path.exists(DATA):
        with open(DATA, newline="") as f:
            for r in csv.DictReader(f):
                rows.append(r)
                seen.add((r["device"], r["event_time_ms"]))
    return rows, seen


def main():
    scale = float(os.environ.get("ADD_ELE_SCALE", "1000"))
    cloud = tinytuya.Cloud(
        apiRegion=os.environ.get("TUYA_REGION", "us"),
        apiKey=os.environ["TUYA_ACCESS_ID"],
        apiSecret=os.environ["TUYA_ACCESS_SECRET"],
    )
    if getattr(cloud, "error", None):
        sys.exit(f"Could not connect to Tuya Cloud: {cloud.error}")

    # Diagnostics: list the plugs this Tuya project can see, so wrong IDs or unlinked plugs are obvious
    seen_devs = cloud.getdevices(verbose=False)
    if isinstance(seen_devs, list):
        print(f"This Tuya project can see {len(seen_devs)} device(s):")
        for d in seen_devs:
            print(f"   {d.get('name')}  ->  {d.get('id')}")
    else:
        print(f"Could not list devices: {seen_devs}")
    for name, dev in devices():
        st = cloud.getstatus(dev)
        print(f"[{name}] {dev} status check: {'OK' if st and st.get('success') else st}")

    rows, seen = load_existing()
    added = 0
    for name, dev in devices():
        res = cloud.getdevicelog(dev, start=-7, evtype=7, params={"codes": "add_ele"})
        if not res or not res.get("success", True) or "result" not in res:
            print(f"[{name}] no logs returned: {res}")
            continue
        logs = res["result"].get("logs", [])
        for e in logs:
            if e.get("code") != "add_ele":
                continue
            key = (name, str(e["event_time"]))
            if key in seen:
                continue
            seen.add(key)
            ts = datetime.datetime.fromtimestamp(int(e["event_time"]) / 1000, TZ)
            rows.append({
                "device": name,
                "event_time_ms": str(e["event_time"]),
                "local_time": ts.strftime("%Y-%m-%d %H:%M"),
                "kwh": f"{float(e['value']) / scale:.4f}",
            })
            added += 1
        print(f"[{name}] {len(logs)} reports fetched")

    rows.sort(key=lambda r: (r["device"], int(r["event_time_ms"])))
    os.makedirs(os.path.dirname(DATA), exist_ok=True)
    with open(DATA, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    print(f"Added {added} new readings. Total stored: {len(rows)}")


if __name__ == "__main__":
    main()
