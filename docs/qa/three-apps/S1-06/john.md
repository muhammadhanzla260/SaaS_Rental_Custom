# S1-06 shared sign-in package: security review (John Gonzalez)

Commits reviewed: b677aac, 11300d8 (arch/three-apps). Own worktree at 11300d8, own databases `qa3_s106_john_a` and `qa3_s106_john_b` (migrated from zero), harness on ports 3200 and 3201 (node http in front of `createAuth(...).handler`, each app with its own secret, cookie prefix `rh-aaa` / `rh-bbb`, own database; env `BETTER_AUTH_SECRET` set to a third value to prove it is not used). Outbox mode, `@example.test` only.

## Verdict: MERGE WITH ONE CONDITION (no bypass found in the code paths in scope; one Medium needs a fix or an explicit decision)

Every requested item passed with evidence, except one gap: better-auth reads `BETTER_AUTH_SECRETS` (plural) from the environment and it overrides the `secret` that createAuth was given (JG-S106-01). That brings back the QM-S1-06-01 class of problem when that variable is set on a shared host. No step was BLOCKED.

## Findings

### JG-S106-01  Medium  security  `BETTER_AUTH_SECRETS` in the environment overrides the per-app `secret`
- packages/auth/src/server.ts:106 (`secret: config.secret`, no `secrets`). better-auth 1.7.7 `dist/context/create-context.mjs:70-71`: `secretsArray = options.secrets ?? parseSecretsEnv(env.BETTER_AUTH_SECRETS)`; if set, `secret = secretsArray[0].value` and the option `secret` is demoted to a legacy decrypt-only fallback.
- `AUTH_SECRET` is NOT a problem: it is only read when `options.secret` is empty, and createAuth refuses that.
- Scenario: two apps on one host (or one `.env`) with `BETTER_AUTH_SECRETS="1:<x>"` set (the documented rotation variable). Both apps then sign with the same key. The apps' own `secret` values are ignored, and createAuth's 32-character check passes while checking the wrong value.
- Proof (in-process, two createAuth with different `secret`): with only `AUTH_SECRET` set, `ctx.secret` A != B, each equals its own option. With `BETTER_AUTH_SECRETS` set: `ctx.secret` A == B (`SSS..`), `secretConfig` becomes an object, and A's option secret is no longer used.
- Proof (HTTP, shared env var, the two harnesses): A's `rh-aaa.session_token` and `rh-aaa.session_data` renamed to `rh-bbb.*` and sent to B `/api/auth/get-session` returned `200` with a SESSION whose user id is A's (`zPbTw6Hb...`). B accepted A's cookie cache. Control without the variable (t3): the same replay returned `null`. Impact is limited because the cookie cache is valid 60 s and the token must also be present, and B's database has no such user. It is the same cross-app trust the QA fix was meant to remove, and with a shared database the user id would exist.
- Fix: pass `secrets: [{ version: 1, value: config.secret }]` to betterAuth so the environment cannot override it, and/or make createAuth throw when `process.env.BETTER_AUTH_SECRETS` is set. Add a test for it.

### JG-S106-02  Low  security  A TOTP code can be used twice inside its 30 s window
- Two password sign-ins for the 2FA user, same TOTP code in both `verify-totp` calls: both `200`, both got a live session cookie. better-auth accepts the same code again until it ages out.
- Scenario: someone who sees a code (shoulder-surf, phishing relay) and already has the password can use it once more. Needs the password, so Low.
- Fix direction: store the last accepted step per user and refuse it again (or accept as a known better-auth limit and note it in the docs).

### JG-S106-03  Low  code quality  The cookie prefix is written twice in apps/web
- apps/web/src/server/auth.ts:15 and apps/web/src/routes.ts:15, both `'better-auth'`. If they drift, the proxy sends signed-in people to sign-in in a loop (not a bypass: the proxy only checks that a cookie exists, and pages validate the session on the server). Both checks refuse a bad value at start but not a different valid one.
- Fix direction: one exported constant used by both.

### JG-S106-04  Info  The per-account limit allows 4 password tries, not 5
- THROTTLE.loginAccount is `limit: 5`. Observed: attempts 1-4 `401`, attempt 5 and later `429`, including the correct password (`429`, no cookie, 14 ms). The 5th call counts as the blocked one. Safer than documented; the comment says "5 per 15 minutes".

### JG-S106-05  Info  Stolen cookie works up to 60 s after sign-out or password reset
- By design (cookie cache `maxAge: 60`). Measured below (item 3). Not a defect; noted so nobody sells it as instant.

### Process note (mine, not a product defect)
At the start I ran the package's own `pnpm test` in the worktree. Its test file loads the repo `.env`, so it ran against the shared `rental_events` database (it creates and deletes its own `auth-<id>@example.test` users). I checked afterwards: 0 leftover `auth-%@example.test` users in `rental_events`. Everything else ran only on my two databases. Worth knowing: `server.test.ts` has no guard against running on the shared database.

## Automated checks
- `packages/auth`: `tsc --noEmit` clean. `vitest run`: 1 file, 7 tests passed.
- I did not run the full monorepo suites or `pnpm audit` (out of scope for this task).

## Evidence by checklist item

### 1. Code review and the two fixed findings
- **QM-S1-06-01 (secret): fixed.** `createAuth` with secret `undefined`, `''` and 31 characters throws "the auth secret is missing or shorter than 32 characters" even with `BETTER_AUTH_SECRET` set in the environment; 32 characters starts. Residual: see JG-S106-01 (the plural variable).
- **QM-S1-06-02 (cookie prefix): fixed.** `createAuth` with no, empty, `a b` and `AB` prefix throws `Invalid cookie prefix`. `createProxy` with no or empty prefix throws; `rh-x` starts.
- **Proxy cookie reading** (`getSessionCookie` with the app prefix): own prefix true, `__Secure-` own true, other app's prefix false, default `better-auth.*` false against `rh-aaa`, `rh-aa` vs `rh-aaa` false (no prefix confusion). A junk value is accepted by the proxy (presence only, cheap check by design); the server validates.
- **Throttles before the hash:** account `401/477,178,160,137 ms` then `429/15,10,10,10 ms`; unknown email the same (`401` ~160 ms, then `429` ~10 ms). Correct password while locked: `429`, no Set-Cookie. A mixed-case, space-padded variant of the locked email is also `429`. Per address: 30 attempts from one IP (spaced to pass better-auth's own 3 per 10 s limit; `auth_throttle` row `login-ip:203.0.113.77` hits=21 then more), then the app's "Too many attempts... use Forgot password" `429` at ~5-15 ms. The wait is `throttleHit` in the `before` hook, ahead of the handler that hashes.
- **BLOCKED_PATHS:** HTTP POST to `/sign-up/email`, `/sign-in/email-otp`, `/email-otp/get-verification-otp`, `/forget-password/email-otp`, `/email-otp/reset-password` all `404`; also the variants `.../sign-up/email/`, `//sign-up/email`, `/SIGN-UP/EMAIL`, `/sign-up%2Femail`, `?x=1`, `/sign-up/./email`, `/sign-in/email-otp/` all `404`; GET `get-verification-otp` `404`. Server call `auth.api.signUpEmail` still works (`ok:true`, used for every account I made).
- **Magic-link rule:** one request each, identical answer `200 {"status":true}` for all four. Mails: verified no-2FA gets the link (`/api/auth/magic-link/verify?token=...` on its own baseURL); UNVERIFIED gets "Finish creating your AppA account" with a link to `/register`, no sign-in link; verified with 2FA gets "Sign in with your password" with a link to `/sign-in`; unknown email gets no mail at all. A used link: `302` with session cookies; replay: `302 ...?error=INVALID_TOKEN`, no cookie.
- **No email in events:** 27 events on B and all of A's events (17 distinct step names, incl. sign-in, codes, reset, 2FA, magic link, sign-out): `JSON.stringify(events).includes('@')` is `false`. Failed attempts carry `knownAccount` and `userId` instead. Event `message` for failures is better-auth's text only.

### 2. Cross-app isolation (A on 3200, B on 3201, separate secrets, prefixes, databases)
- A's cookies sent to B `get-session` (`rh-aaa.*`): `200 null`. B's cookies to A: `200 null`.
- A's cookies renamed to B's prefix, and the reverse: `null`. A's raw unsigned token under B's name: `null`. A's `session_data` alone renamed to B: `null`.
- Same email, different passwords in both databases: A with B's password `401`, B with A's `401`, no cookies. Reset in A (token from the outbox): A `200`, token replay `400 INVALID_TOKEN`; B still signs in with its own password, rejects A's new password, and B's older session still valid. A's old password rejected.
- Set-Cookie on both apps, `session_token` and `session_data`: `Path=/; HttpOnly; SameSite=Lax`, no `Domain`, own prefix only. (Not served over https here, so `Secure` not observable.)
- Outbox links: A's code mail `http://127.0.0.1:3200/verify-email?email=...`, B's `http://127.0.0.1:3201/...`; reset link `http://127.0.0.1:3200/api/auth/reset-password/<token>`; magic link and "Finish creating" / "Go to sign-in" links all on the sender's own baseURL.
- Origin check: POST to A from `Origin: http://127.0.0.1:3201` (the other app) `403`, from an evil origin `403`.
- Reset request answer identical for known and unknown email (`200`, same message).
- Exception: JG-S106-01 when `BETTER_AUTH_SECRETS` is set.

### 3. Account takeover rules
- **Unconfirmed cannot sign in:** `403 EMAIL_NOT_VERIFIED`, 0 Set-Cookie, and a code was mailed (outbox shows "<code> is your AppA code").
- **Register again replaces the unconfirmed password** (the same calls as `registerStartAction`'s unverified branch, replayed in the harness, not the Next action itself): attacker registers the victim's email; attacker sign-in `403`; victim registers again (`replaced`), the earlier code now `400 INVALID_OTP`, attacker password `401`; victim verifies with the new code `200`; after that the attacker password `401`, victim password `200`.
- **Email codes:** 5 wrong codes `400 INVALID_OTP`, the 6th `403 TOO_MANY_ATTEMPTS`, then the CORRECT code `400 INVALID_OTP` (code gone). Expiry: DB `ttl` is `00:10:00`; a correct code with `expires_at` moved into the past gives `400 OTP_EXPIRED`. Stored hashed: value is `S4B-4p7XU...:0` (43-char hash plus attempt counter, 45 long); the plain 6-digit code is not in it.
- **Backup codes:** 10 generated. First use `200`; the same code on a new 2FA sign-in `401 INVALID_BACKUP_CODE`, no session; a different code `200`. Password-only sign-in of a 2FA account sets only the `two_factor` cookie; `session_token`/`session_data` are cleared (`Max-Age=0`) and `get-session` returns `null`.
- **revokeSessionsOnPasswordReset:** two device sessions, reset: both token-only cookies `null` at once (database gone). With the full cookie jar the cache keeps working until it expires (see below).
- **Sign-out and the cookie cache:** token-only after sign-out `null` at once; the full jar (with `session_data`) still returned a session immediately, and `null` at 62 s (same for the reset device). `revoke-other-sessions`: the other device's cached cookie still accepted right after, as expected within 60 s. So the bound holds: gone by 60 s, not instant (JG-S106-05).
- **Mail cap (QA AC-02):** after 5 mails to one address in an hour the 6th reset mail was not sent (the reset link was missing from the outbox for that address).

## Not checked
- The Next.js server actions and pages end to end (only `createAuth`, its handler and the same adapter calls the register action makes); no production build of the apps; no browser run.
- HTTPS-only behaviour (`Secure` flag, `__Secure-` prefix) and real proxy-added `x-rh-client-ip` (the harness sets the header directly, as the proxy would).
- Full monorepo tests and the dependency audit.

## Cleanup
Harness processes stopped (ports 3200 and 3201 free). Databases `qa3_s106_john_a` and `qa3_s106_john_b` dropped (0 remain). My worktree removed. Scratch files removed. Nothing tracked was changed; `.env` values were never printed; `rental_events` has 0 leftover test users from the one test run. The other worktrees in the list (`qa_anna_s106`, `qa_s106_wt`, `rh-wt-s106fix`) belong to other people and were not touched.
