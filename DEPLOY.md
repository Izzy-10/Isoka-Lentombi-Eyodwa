# Deploy Isoka (Firebase + Vercel)

Two places only: **Firebase** (login, database, photos) and **Vercel** (the website and the `/api` server). Do the steps in order.

## 1. Your GitHub repo
The files sit at the top of the repo: `api/`, `src/`, `public/`, `index.html`, `package.json`, `vercel.json`, `firestore.rules`.
- Delete the stray files `api/matches', matchRoutes` and `scripts/1`.
- Your old Love Match pages (`login.html`, `chat.html` and so on) aren't used. Leave them or move them into a folder called `old`.
- Never commit a `.env` file or the Firebase key file.

## 2. Firebase
1. **Authentication → Sign-in method:** turn on Phone, Google, Email/Password.
2. **Authentication → Settings → Authorized domains:** add your Vercel domain.
3. **Firestore Database:** open it. If you have none, tap **Create database** (production mode; choose a region close to South Africa if offered).
4. **Firestore → Rules:** replace everything with the contents of `firestore.rules`, then **Publish**.
   This closes Firestore to browsers. It is what keeps people from reading each other's data. **It also stops your old Love Match app, which read Firestore directly from the browser.** Your Love Match login accounts still work in Isoka.
5. **Storage:** needs the **Blaze** plan (pay-as-you-go with a free allowance; Firebase no longer offers Storage on the free plan). Tap Get started, then on the **Rules** tab paste the rules from `STORAGE_RULES.txt` and Publish.
6. **Project settings → Service accounts → Generate new private key.** Open the downloaded file and copy **all** of its text. You'll paste it into Vercel next. Don't share it or commit it.

## 3. Vercel
Project → **Settings → General:** Framework Vite, **Root Directory empty**. Then **Settings → Environment Variables** (tick Production, Preview and Development):

| Name | Value |
|---|---|
| `VITE_FIREBASE_API_KEY` | from Firebase → Project settings → Your apps |
| `VITE_FIREBASE_AUTH_DOMAIN` | same |
| `VITE_FIREBASE_PROJECT_ID` | same |
| `VITE_FIREBASE_STORAGE_BUCKET` | same, for example `lovematch-d29d4.firebasestorage.app` |
| `VITE_FIREBASE_APP_ID` | same |
| `FIREBASE_CREDENTIALS_JSON` | the whole key file text from step 2.6 |
| `FIREBASE_STORAGE_BUCKET` | same value as the website's storage bucket |
| `ADMIN_UIDS` | your own User UID (after you sign up in the app: Firebase → Authentication → Users → copy the User UID) |
| `CRON_SECRET` | any long random text (used for the daily cleanup) |
| `PAYSTACK_SECRET_KEY` | your **test** secret key, when you're ready for payments |

**Temporary, for testing without photos:** add `VITE_ALLOW_SKIP_PHOTOS` = `1` and `ALLOW_NO_PHOTOS` = `1`. A "Skip photos for now" button appears. People without photos are never shown to anyone else. **Delete both before launch.**

Then **Deployments → latest → ⋯ → Redeploy.** Settings only apply to a new build.

## 3b. Google sign-in on phones (important)
Phones and modern browsers block Firebase's default sign-in hand-off when your site isn't on Firebase's own address. The symptom: the Google window opens, you pick an account, and nothing changes. Firebase's fix is to run the helper from your own address. `vercel.json` already forwards `/__/auth` for you. You do three things:
1. **Vercel:** set `VITE_FIREBASE_AUTH_DOMAIN` to your Vercel address with no `https://` and no slash, for example `your-site.vercel.app`. (Not `lovematch-d29d4.firebaseapp.com`.)
2. **Google Cloud Console:** open `console.cloud.google.com/apis/credentials`, choose the project `lovematch-d29d4`, open **Web client (auto created by Google Service)**. Under **Authorized redirect URIs** tap Add URI and enter `https://your-site.vercel.app/__/auth/handler` (the ending `/__/auth/handler` matters). Save. It can take a few minutes to start working.
3. **Firebase → Authentication → Settings → Authorized domains:** your Vercel address must be in the list.
Redeploy after step 1. If you later add your own domain, repeat this with that address.

## 4. Check the server is alive
Open `https://YOUR-SITE.vercel.app/api` in your browser. You should see something like `{"ok":true,"server":"isoka","firebase_key":"ok",...}`. It lists which server settings are present (never their values). Fix anything that says `missing` or `not valid`, then redeploy.
If you see your website's page instead of that, the `api` folder (with `index.js`) isn't deployed, or `vercel.json` is the old one.

## 5. Paystack (when ready)
Paystack → Settings → API Keys & Webhooks → webhook URL: `https://YOUR-SITE.vercel.app/api/payments/webhook`. Test with test cards first. Only switch to the live key after Paystack activates your business.
The server asks Paystack directly to confirm every payment, so a fake webhook can't upgrade anyone.

## 6. Make yourself an admin
Sign up in the app, copy your User UID into `ADMIN_UIDS`, redeploy. **Settings → Admin** now lists selfies to check and open reports.

## 7. Smoke test (two phones or two accounts)
- [ ] Sign up, finish setup (with photos, or skip if testing)
- [ ] Second account: like each other, see the match popup
- [ ] Chat both ways (new messages appear within about 3 seconds); "Read" shows
- [ ] Block from a chat. The chat ends
- [ ] Report someone. It shows in Settings → Admin
- [ ] Settings → Get verified, then approve it in Admin. The gold badge appears and the selfie is deleted
- [ ] Hit the 10-swipe limit
- [ ] Settings → Download my data. Settings → Delete account (use a throwaway account)

## 8. One-time index (optional, only if you see a warning)
Alerts work without it. If Vercel's logs mention `Notifications index missing`, open the link inside that log line and tap Create, or deploy `firestore.indexes.json` with the Firebase CLI.

## 9. Costs and limits on free plans
- **Firestore free allowance:** 50,000 reads and 20,000 writes a day. One Discover call reads up to about 200 profiles in the worst case. An open chat reads about 1 document per 3-second check. Fine for testing and early users; watch the Usage tab in Firebase.
- **Vercel free plan:** each server call must finish in 10 seconds; the app's calls take well under 2.
- **Storage** needs Blaze; Phone login SMS costs extra beyond Firebase's free amount.

## 10. Do not launch until
- [ ] `ALLOW_NO_PHOTOS` and `VITE_ALLOW_SKIP_PHOTOS` are deleted
- [ ] Privacy policy and Terms are finished (`src/content/legal.js`) and a lawyer has reviewed them
- [ ] Phone test numbers are removed from Firebase; Paystack is on the live key
- [ ] Someone checks Admin daily (selfies and reports)
- [ ] Firestore backups are planned (scheduled exports need Blaze)
- [ ] `TERMS_VERSION` is set to the version you published

## What the app does not do yet
- Verified badge is manual and optional. It is not a background check.
- Chat is near live (checks every 3 seconds), not instant.
- Payments are 30-day passes with no auto-renew.
- No push or email notifications. Alerts show inside the app.
- Some free-tier limits (message speed) are per server instance, so they slow spammers rather than stop them.
