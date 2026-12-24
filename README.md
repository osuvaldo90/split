# Split

Real-time collaborative bill splitting for groups.

> Built using [Claude Code](https://claude.ai/claude-code) + [GSD (Get Shit Done)](https://github.com/glittercowboy/get-shit-done) — a planning system that turns Claude into a solo dev powerhouse.

## Features

- **Receipt OCR** - Snap a photo, AI extracts line items automatically
- **Real-time sync** - Changes appear instantly for all participants
- **Shareable codes** - 6-character codes to join any bill
- **Collaborative claiming** - Multiple people can split the same item
- **Smart calculations** - Tax and tip distributed proportionally

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite
- **Styling:** TailwindCSS v4
- **Backend:** Convex (real-time database)
- **AI:** Claude API (receipt parsing)

## Quick Start

```bash
# Install dependencies
npm install

# Start Convex backend (first time will prompt for project setup)
npx convex dev

# In another terminal, start the dev server
npm run dev
```

The app will be available at `http://localhost:5173`.

## Environment Variables

Create a `.env.local` file in the project root:

```bash
ANTHROPIC_API_KEY=your_api_key_here
```

**Getting an API key:**

1. Go to [console.anthropic.com](https://console.anthropic.com)
2. Create an account or sign in
3. Navigate to API Keys and create a new key
4. Copy the key to your `.env.local` file

The API key is required for receipt OCR functionality.

**Daily scan limit:** receipt scanning has a daily limit for the whole app (100 by default) and for each bill (10). To change the app's limit, set `SCAN_DAILY_LIMIT` on the Convex deployment (`npx convex env set SCAN_DAILY_LIMIT 50`; `0` turns scanning off). The day starts at 10:00 UTC. Items can always be added by hand.

**Photo check:** each receipt photo gets a quick [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) check before upload. Local development and tests use Cloudflare's [test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) by default and need no setup. For a deployed site:

| Variable                    | Where             | Production      | Previews                    |
| --------------------------- | ----------------- | --------------- | --------------------------- |
| `VITE_TURNSTILE_SITE_KEY`   | Site build        | Real site key   | Always-pass test site key   |
| `TURNSTILE_SECRET_KEY`      | Convex deployment | Real secret key | Always-pass test secret key |
| `TURNSTILE_ALLOW_TEST_KEYS` | Convex deployment | Never set       | `true`                      |

The widget uses Managed mode. Its hostnames must match `ALLOWED_HOSTNAMES` in `convex/turnstile.ts`. If the keys are missing or wrong, photos can't be uploaded and an alert is sent; items can still be added by hand.

## Project Structure

```
src/
  components/    # React components
  pages/         # Route pages (Home, Bill)
  lib/           # Utilities and helpers

convex/
  schema.ts      # Data model
  *.ts           # Backend functions (queries, mutations, actions)

docs/
  architecture.md  # Key patterns and design decisions
```

## Documentation

- [Architecture Overview](docs/architecture.md) - Key patterns, data model, and design decisions

## Testing

```bash
# Run unit tests (Vitest)
npm test

# Run unit tests in watch mode
npm run test:watch

# Run E2E tests (Playwright). Starts its own local Convex backend and Vite;
# needs Node 22+, but no Convex account or ANTHROPIC_API_KEY (receipt scans
# are mocked). Refuses to start if .env.local points at a cloud deployment.
# A dev server already running on :5173 is reused as-is, skipping that check:
# stop it first. Needs to reach challenges.cloudflare.com: the photo check runs
# with Cloudflare's test keys.
npm run test:e2e

# Run E2E tests with UI
npm run test:e2e:ui

# Run all tests (unit + E2E)
npm run test:all
```

## Development

```bash
# Run dev server
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview
```

## License

MIT
