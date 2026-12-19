# Deploying the gym site on Cloudflare

Front end (`public/`), back end (`src/index.js`, a Cloudflare Worker) and database (D1) all deploy to one Cloudflare account. Free plan is enough.

## One-time setup (about 10 minutes)

You need Node.js installed and a free Cloudflare account. Run these in the project folder:

```
npm install
npx wrangler login
npx wrangler d1 create gym-db
```

1. The last command prints a `database_id`. Paste it into `wrangler.jsonc` in place of `PASTE-YOUR-DATABASE-ID-HERE`. (If Wrangler offers to add the binding for you, say no. It is already in the file.)
2. Create the tables in the live database:
   ```
   npx wrangler d1 execute gym-db --remote --file=schema.sql
   ```
3. Deploy:
   ```
   npx wrangler deploy
   ```
   It prints your live address, like `https://gym-workout-site.<your-name>.workers.dev`. Open it, register an account, and try the plan and track pages.

## Optional: auto-deploy from GitHub

1. Push this folder to a GitHub repo (`.gitignore` already keeps secrets and junk out).
2. In the Cloudflare dashboard go to Workers & Pages, create a project from a Git repository, and pick the repo. The default deploy command (`npx wrangler deploy`) is correct.
3. After that, every push to the main branch redeploys the site.

## Try it on your own computer first

```
npm run db:local
npm run dev
```
Then open the address it prints (usually http://localhost:8787).

## Security built in

- Passwords: salted PBKDF2-SHA256 hashes (never stored in plain text).
- Login: random session token in an HttpOnly, Secure, SameSite=Strict cookie. Only a hash of the token is stored in the database.
- Brute-force protection: repeated wrong logins from one address get blocked for 15 minutes. Registration is limited too.
- Database: every query is parameterised and filtered by the logged-in user, so nobody can read or change another user's data.
- Inputs: validated and size-limited on the server. Page output is escaped in the browser.
- CSRF: SameSite=Strict cookies plus an origin check on every write.
- Browser protections: Content-Security-Policy, HSTS, no framing, no content sniffing (`public/_headers`).
- HTTPS is automatic on Cloudflare.

## Good to know

- **Error 1102 on register or login:** the free Workers plan allows 10 ms of CPU per request, and password hashing is deliberately heavy. If you see it, set `PBKDF2_ITERATIONS` in `wrangler.jsonc` to `"60000"` and redeploy (existing accounts keep working). Workers Paid ($5/month) removes the limit and lets you keep 100,000.
- **Extra protection (free):** in the Cloudflare dashboard, add a rate-limiting rule for `/api/login` under Security, WAF.
- **No password reset or email check yet.** Anyone can register with any email, and a forgotten password cannot be recovered.
- **Photo background:** the dark gym image loads from Unsplash. Download it into `public/` and update `style.css` if you want the site fully self-contained.
