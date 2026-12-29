# MedVault • Verifiable lab timelines

MedVault compares whole-blood hemoglobin, hematocrit and platelet results from
text-based PDFs. Each point links to a source row. Missing units, conflicting
samples and bounded results go to review. Use synthetic data for this prototype.

## Reproduce the demo

Use Node 24 and Poppler with `pdftotext -tsv` and `pdftoppm` (Debian package
`poppler-utils`). From the repository root, install the server dependencies once.

```sh
cd server
npm ci --legacy-peer-deps --replace-registry-host=always
npm run --silent labs
npm test
npm run labs:check
npm run --silent benchmark
```

The demo and benchmark run locally without MongoDB, cloud credentials or AI.
The tests include loopback HTTP fixtures. February's 132 g/L converts to
13.2 g/dL, matching January. March changes by +0.3 g/dL. April has no printed
unit and remains outside the timeline.

## Run the application

1. Start MongoDB on loopback port 27017. In `server/`, run `npm run integration`
   against local MongoDB. Tests create and remove isolated temporary databases.
2. Configure Firebase Google sign-in. Authorize the client hostname in Firebase.
   Set `FIREBASE_PROJECT_ID` in the server environment to the web project's ID.
   The server can also read `VITE_FIREBASE_PROJECT_ID` from its process environment.
   Run `npm run dev` in `server/`. The API and worker use
   `mongodb://127.0.0.1:27017/medvault` by default, configurable via `MONGO_URI`.
3. Set the Firebase web configuration in `client/.env.local` or the client
   environment. Use `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
   `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`,
   `VITE_FIREBASE_MESSAGING_SENDER_ID` and `VITE_FIREBASE_APP_ID`.
   Keep provider keys and service account credentials server-side.
4. In `client/`, run `npm install --no-save --replace-registry-host=always`,
   then `npm run dev -- --strictPort`. This preserves the existing client lockfile
   despite its npm peer resolution issue. Vite proxies /api to port 3001.
   Use a same-origin reverse proxy for a built client or set `VITE_API_URL`
   and the server's `CLIENT_URL` for separate origins.
5. Sign in on port 5173 and upload the four PDFs in `server/test/fixtures/`.
   Upload March twice to check deduplication. Open Timeline, then February's
   source. Check the highlighted row, page 2 and conversion rule. Open April in
   Review. For a synthetic correction exercise only, use the supplied scenario
   that the lab independently confirmed g/L. Record that reason and verify
   13.4 g/dL and a delta of −0.1. Never guess units from magnitude.

Run `npm run build` in both packages. The compiled API starts with `npm start`
in `server/`. GET /api/health reports database connectivity. GET /api/labs
requires a verified Firebase ID token.

See [engineering results and limits](docs/RESULTS.md), [implementation history](docs/PROGRESS.md)
and the [proposal](docs/MedVault.md). The [previous product documentation](legacy/README.md)
describes parked functionality.
