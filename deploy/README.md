# Running the pipeline on a shared server

The server also hosts other apps, so the pipeline stays in its own folder
(`/opt/kyp-pipeline`) and its own container: no ports, its own network, at
most 1 CPU and 1 GB of memory, logs capped at 30 MB, and it stops by itself if
free disk would drop below 10 GB. It never touches the proxy, other Compose
projects or their databases.

**The server only runs releases the owner signed.** A release is a tag named
`release-...`, signed on the owner's computer with their signing key. Before
any code is checked out or built, `deploy/update.sh` verifies the signature
against `/etc/kyp-pipeline/allowed_signers`, a file kept on the server and
never in the repository. Code pushed by anyone else, or a release they sign,
is refused. Release tags are protected on GitHub: they cannot be moved or
deleted.

Replace `<server>` with your server's login. Run each step only after the
previous one looked right.

## 1. Read-only check

```bash
ssh <server> 'git --version; docker compose version; df -h / | tail -1; free -h | sed -n 2p'
```

Git 2.34 or later is needed to check SSH signatures.

## 2. Sign a release (on your computer)

```bash
cd ~/Desktop/kyp-pipeline && git tag -s release-YYYY-MM-DD -m "release-YYYY-MM-DD" <commit> && git push origin release-YYYY-MM-DD
```

## 3. First install (once)

The trusted key goes to the server first, straight from your computer:

```bash
scp ~/.kyp/allowed_signers <server>:/tmp/kyp-allowed-signers
ssh <server> 'mkdir -p /etc/kyp-pipeline && mv /tmp/kyp-allowed-signers /etc/kyp-pipeline/allowed_signers && chmod 644 /etc/kyp-pipeline/allowed_signers'
```

Download the code without running any of it, and check the release with git
itself (not with code from the download):

```bash
ssh <server> 'git clone --quiet https://github.com/nadiabhore-dotcom/kyp-pipeline.git /opt/kyp-pipeline && cd /opt/kyp-pipeline && git -c gpg.format=ssh -c gpg.ssh.allowedSignersFile=/etc/kyp-pipeline/allowed_signers verify-tag release-YYYY-MM-DD && echo VERIFIED'
```

Only if it printed `VERIFIED`: move to that release, then set up data and settings.

```bash
ssh <server> 'cd /opt/kyp-pipeline && git -c advice.detachedHead=false checkout --quiet refs/tags/release-YYYY-MM-DD && mkdir -p data && chown 1000:1000 data'
scp ~/Desktop/kyp-pipeline/.env <server>:/opt/kyp-pipeline/.env
ssh <server> 'chmod 600 /opt/kyp-pipeline/.env && cd /opt/kyp-pipeline && docker compose -f deploy/docker-compose.yml build'
```

## 4. Dry run: fetch one district, upload nothing

```bash
ssh <server> 'cd /opt/kyp-pipeline && docker compose -f deploy/docker-compose.yml run --rm pipeline src/cycle.mjs --state 10 --districts 188 --years 2024-2024 --plan-years 2024-2024 --fetch-only --out /data/out'
```

## 5. Staging run: upload to the bucket's staging/ folder only

```bash
ssh <server> 'cd /opt/kyp-pipeline && docker compose -f deploy/docker-compose.yml run --rm pipeline src/cycle.mjs --state 10 --districts 188 --years 2024-2024 --plan-years 2024-2024 --prefix staging/ --out /data/out'
```

## 6. Later releases

Sign a new release (step 2), then:

```bash
ssh <server> '/opt/kyp-pipeline/deploy/update.sh release-YYYY-MM-DD'
```

## 7. Schedule

Added after the branch is reviewed and merged: one systemd timer that runs the
cycle at night.

## Undo everything

```bash
ssh <server> 'cd /opt/kyp-pipeline && docker compose -f deploy/docker-compose.yml down --rmi local; rm -rf /opt/kyp-pipeline /etc/kyp-pipeline'
```

This removes the pipeline's image, network, folder, data, settings and trusted
key, and nothing else.
