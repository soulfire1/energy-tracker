# Site Energy Tracker

Pulls usage from the Arlec Grid Connect plugs (via Tuya Cloud) every 6 hours and publishes a dashboard.
Nothing needs to stay open on your computer.

## One-time setup (about 15 minutes)

1. Create a free GitHub account, then a new **public** repository called `energy-tracker`.
2. Upload every file from this folder, keeping the `.github/workflows` folder.
3. In the repo: **Settings > Secrets and variables > Actions > New repository secret**. Add:
   - `TUYA_ACCESS_ID`: Access ID from your Tuya IoT Platform project
   - `TUYA_ACCESS_SECRET`: Access Secret from the same project
   - `TUYA_REGION`: your project's data centre: `us` (Western America), `eu` (Central Europe), `sg` (Singapore), `in` or `cn`
   - `TUYA_DEVICES`: your plugs as `Site Office=DEVICEID;Kitchen=DEVICEID`
4. **Settings > Pages > Build and deployment > Source: GitHub Actions**.
5. **Actions > Energy tracker > Run workflow**. When it finishes, your dashboard link is shown on the run
   (it looks like `https://YOURNAME.github.io/energy-tracker/`). Bookmark it.

## Good to know

- Tuya Cloud only keeps about 7 days of plug history, so the tracker starts from 7 days before the first run.
- Check the first day's kWh against the Grid Connect app. If it is out by 10x or 100x, add a secret or env
  `ADD_ELE_SCALE` (default 1000) to `logger.py`'s step in the workflow and adjust.
- Your electricity rate is set in `.github/workflows/energy.yml` (`RATE_C_PER_KWH`, default 30c).
- Adding a plug later: add `;Name=DEVICEID` to the `TUYA_DEVICES` secret.
- The Tuya IoT Platform's free Core cloud service has an expiry date. If runs start failing, log in to the
  platform and extend it.
- Raw readings are saved in `data/readings.csv` in the repo, which opens in Excel.
