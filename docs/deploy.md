# Deploy the read-only demo

The demo runs with `DEMO_MODE=true`. Every page works with real results, but uploads, edits and model calls are off, so writes return 403. No API key is needed. Free tiers of Neon (Postgres) and Vercel (the app) are enough.

**1. Export the results to show** (locally, after extracting shipments, suggesting HS codes and running the evals):

```bash
npm run demo:export -- --shipments SC-TEA-02,SC-ELEC-02   # writes demo/seed.json; commit it
```

**2. Fill the database.** Create a free project at neon.tech and copy its connection string, then run:

```bash
export DATABASE_URL="postgresql://…neon.tech/neondb?sslmode=require"
npx prisma migrate deploy
npm run tariff:load
npm run demo:seed -- --confirm
unset DATABASE_URL
```

**3. Deploy.** Push the repo to GitHub, import it at vercel.com/new, and set these variables:

| Variable | Value |
|---|---|
| `DATABASE_URL` | the Neon connection string |
| `DEMO_MODE` | `true` |
| `NEXT_PUBLIC_REPO_URL` | the GitHub repo URL (shown in the demo banner) |

Then put the Vercel URL in place of `DEMO_URL` in the README. To refresh the demo, export again and re-run `demo:seed` against Neon.
