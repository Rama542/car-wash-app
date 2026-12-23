# Clean Ova

Doorstep car wash: customer app, partner (washer) app, owner dashboard and API.

Everything lives in [`clean-ova/`](clean-ova/). Start with [`clean-ova/LAUNCH.md`](clean-ova/LAUNCH.md)
for keys, deployment on a KVM server, store release and scaling.

| Folder | What | Runs on |
|---|---|---|
| `clean-ova/backend` | Express + MySQL API (Docker) | KVM server (`clean-ova/deploy/docker-compose.yml`) |
| `clean-ova/admin-web` | Owner dashboard (Vite + React) | Same KVM server (or Vercel via `vercel.json`) |
| `clean-ova/customer-app` | Customer app (Expo) | Google Play / App Store via EAS |
| `clean-ova/staff-app` | Partner app (Expo) | Google Play / App Store via EAS |
| `clean-ova/deploy` | Server setup, Docker Compose, Caddy (HTTPS), backups | – |
