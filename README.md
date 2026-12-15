# Clean Ova

Doorstep car wash: customer app, partner (washer) app, owner dashboard and API.

Everything lives in [`clean-ova/`](clean-ova/). Start with [`clean-ova/LAUNCH.md`](clean-ova/LAUNCH.md)
for keys, deployment (Render + Vercel), store release and scaling.

| Folder | What | Hosted on |
|---|---|---|
| `clean-ova/backend` | Express + MySQL API (Docker) | Render (`render.yaml`) |
| `clean-ova/admin-web` | Owner dashboard (Vite + React) | Vercel (`vercel.json`) |
| `clean-ova/customer-app` | Customer app (Expo) | Google Play / App Store via EAS |
| `clean-ova/staff-app` | Partner app (Expo) | Google Play / App Store via EAS |
