# Discord in English, verification with captcha

Approved by the owner on 2026-12-09 ("Ja, leg los").

## Intent

Everything members see on the Nexus Discord is English. New members see only #welcome and
#rules until they confirm the rules and pass a captcha on a Nexus-styled page; then the bot
gives them the **Member** role and every other channel opens up.

## Goals

- All Discord-facing text in English: category, channel and role names, channel topics,
  pinned posts, templates, header images, sticker names, worker replies, slash commands.
- New role **Member**, granted only by the verification flow.
- Without Member: #welcome and #rules (read only). With Member: everything the old
  @everyone saw. Team and Admin keep their rights; Kunde becomes **Customer**.
- Verification page in the Nexus style (dark, red accent, N mark), works on phones.

## Non-goals

- The launcher's own texts stay German for now. `loader/api/contract.json` is not changed;
  Discord gets its own English error texts (`discord/design/errors.en.mjs`).
- No Discord login on the verification page.
- Buying a domain is done separately in the Cloudflare dashboard with the owner.

## Approaches considered

1. **Button in #rules → personal one-time link → captcha page → role** (chosen). The button
   click tells the worker who the member is, so the page needs no login. Simple and fast.
2. Discord OAuth login on the page, then captcha. More robust against a leaked link, but one
   more screen for every member, and the one-time link already expires after 10 minutes.
3. Discord's built-in rules screening only. Cannot redirect to a website, so no captcha.

## Design

- **Rules post** gets a red button "Accept rules & verify" (`verify:start`).
- **Worker, `verify:start`:** member already has Member → ephemeral "You're already verified."
  Otherwise a random 32-byte token is stored in KV (`verify:<token>` → Discord ID, 10 min TTL)
  and the reply is an ephemeral message with a link button "Verify now" to
  `<PUBLIC_BASE_URL>/verify?t=<token>`.
- **`GET /verify`:** the page with Cloudflare Turnstile. Expired or unknown link → a page
  that says so and links back to Discord.
- **`POST /verify`:** rate limit per IP, check the token, verify Turnstile server-side
  (`TURNSTILE_SECRET`), delete the token (one use), add `MEMBER_ROLE_ID` via the bot,
  audit `verify_ok`, then a success page that redirects to `https://discord.com/channels/<GUILD_ID>`.
- **Headers:** strict CSP (only `challenges.cloudflare.com` besides self), no framing,
  `Referrer-Policy: no-referrer` (the token is in the URL). The token is never logged.
- **New worker config:** `MEMBER_ROLE_ID`, `TURNSTILE_SITE_KEY`, `PUBLIC_BASE_URL` (vars),
  `TURNSTILE_SECRET` (secret). Turnstile widget created through the Cloudflare API.
- **Slash commands:** `/key create|info|revoke`, `/license info|reset-device|unrevoke`;
  options `tier, count, note, key, user, reason, force`. Re-registered after deploy.
- **Setup tool:** new audience `member`; channel access per the matrix above. Onboarding
  channels only block hiding while onboarding is enabled (it is disabled on the server).

## Left to the builder

Exact English copy, page layout details, test updates.
