# kyp-pipeline

Fetches public finance records of India's panchayats from
[eGramSwaraj](https://egramswaraj.gov.in/) into files: XV Finance Commission
fund flows, and for every Gram Panchayat, Panchayat Samiti and Zila Parishad,
its works, their payments and the details of each payment voucher.

This repository holds **code only, never data**. Fetched records go to a
private storage bucket. A leak check (`tools/leak-check.mjs`) runs before every
commit and on every push, and refuses email addresses, phone numbers, IP
addresses, local paths, keys, data files and real-email commit identities.

## How it works

- **Only CAPTCHA-free sources.** Since late 2026 the per-panchayat voucher list
  needs a CAPTCHA, so vouchers are reached through works: plans, each plan's
  works, each work's payments (which name the voucher), then the voucher.
- **Sensitive fields are sealed.** Payees' bank account numbers and the phone
  numbers of the officials who prepare and approve payments are encrypted with
  `keys/sealing-public.pem` before storage. Only the data owner's private key,
  which is never in this repository, opens them.
- **A cost guard.** Before any upload, `src/usage.mjs` reads this month's
  storage usage from Cloudflare's analytics and refuses work that would pass the
  budget. Only files whose content changed are uploaded; nothing is listed or
  deleted.
- **Polite to the portal.** At most 16 requests in flight per machine; retries
  back off.

## Running it

Needs Node 22 or later and no other dependencies.

```bash
node src/run.mjs --state 10 --districts 188 --out out
node --env-file=.env src/upload.mjs --state 10 --out out --dry-run
node --test test/*.test.mjs
```

`.env.example` lists the settings; real values live in `.env` (never committed)
or in the CI's encrypted secrets.
