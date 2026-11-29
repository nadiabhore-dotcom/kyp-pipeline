# Running the pipeline on a shared server

The server also hosts other apps, so the pipeline stays in its own folder
(`/opt/kyp-pipeline`) and its own container: no ports, its own network, at
most 1 CPU and 1 GB of memory, logs capped at 30 MB, and it stops by itself if
free disk would drop below 10 GB. It never touches the proxy, other Compose
projects or their databases.

Replace `<server>` with your server's login. Run each step only after the
previous one looked right.

## 1. Read-only check

```bash
ssh <server> 'docker compose version; df -h / | tail -1; free -h | sed -n 2p'
```

## 2. Set up (creates one new folder, changes nothing else)

```bash
ssh <server> 'git clone --branch server-runner https://github.com/nadiabhore-dotcom/kyp-pipeline.git /opt/kyp-pipeline && mkdir -p /opt/kyp-pipeline/data && chown 1000:1000 /opt/kyp-pipeline/data'
```

Copy the settings from your computer (the secrets go straight from your
machine to the server, never through chat or GitHub), then lock them down:

```bash
scp ~/Desktop/kyp-pipeline/.env <server>:/opt/kyp-pipeline/.env
ssh <server> 'chmod 600 /opt/kyp-pipeline/.env'
```

Build the image (about a minute; downloads the small `node:22-alpine` base):

```bash
ssh <server> 'cd /opt/kyp-pipeline && docker compose -f deploy/docker-compose.yml build'
```

## 3. Dry run: fetch one district, upload nothing

```bash
ssh <server> 'cd /opt/kyp-pipeline && docker compose -f deploy/docker-compose.yml run --rm pipeline src/cycle.mjs --state 10 --districts 188 --years 2024-2024 --plan-years 2024-2024 --fetch-only --out /data/out'
```

## 4. Staging run: upload to the bucket's staging/ folder only

```bash
ssh <server> 'cd /opt/kyp-pipeline && docker compose -f deploy/docker-compose.yml run --rm pipeline src/cycle.mjs --state 10 --districts 188 --years 2024-2024 --plan-years 2024-2024 --prefix staging/ --out /data/out'
```

## 5. Schedule

Added after the branch is reviewed and merged: one systemd timer that runs the
cycle at night.

## Undo everything

```bash
ssh <server> 'cd /opt/kyp-pipeline && docker compose -f deploy/docker-compose.yml down --rmi local; rm -rf /opt/kyp-pipeline'
```

This removes the pipeline's image, network, folder, data and settings, and
nothing else.
