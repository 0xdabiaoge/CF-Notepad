# CF Notepad Security Baseline

## Scope

- The application has one administrator account and no public registration.
- The application is strictly for personal use. It has no sharing links, public-note routes, collaborators, invitations, multi-user permissions, or anonymous access.
- Sharing and collaboration are absent from the data model and API, rather than being optional features that can be enabled later.
- A username and password are required to sign in.
- A new or unrecognized device must also pass TOTP verification.
- A recognized device can skip TOTP during normal sign-in while its trust is valid.
- Google Authenticator and other RFC 6238-compatible authenticator apps are supported.

## Initial Setup

1. Initial setup is protected by a deployment-time, one-use setup secret.
2. The administrator creates the account and password.
3. The application generates a TOTP secret and displays its QR code.
4. Setup cannot finish until a valid TOTP code is submitted.
5. The application generates one-time recovery codes for offline storage.
6. Successful setup permanently disables the setup endpoint.

## Passwords And Authentication

- Passwords are hashed with Argon2id using parameters benchmarked for the Worker runtime.
- TOTP follows RFC 6238 and permits only a narrow clock-skew window.
- Authentication attempts are rate-limited by account and source address.
- Repeated failures can require Cloudflare Turnstile and temporary login throttling.
- Public account creation and additional administrator creation are disabled.
- Login responses must not reveal whether an account exists.

## Trusted Devices

- Device recognition uses a cryptographically random device token, not IP address or browser fingerprinting.
- The raw device token is stored only in a Secure, HttpOnly, SameSite=Strict cookie.
- D1 stores only a hash of the device token.
- Each record includes a user-visible device name, browser summary, creation time, last-used time, expiry, and recent network information for auditing.
- Clearing cookies, using private browsing, or changing browser profiles makes the device unrecognized.
- The default trust period is 90 days and can be renewed during normal use.
- Trusted devices can be reviewed and revoked from Settings.
- A trusted-device token does not replace the administrator password.

## Sessions

- Session identifiers are cryptographically random and stored as hashes in D1.
- Session cookies use Secure, HttpOnly, and SameSite=Strict attributes.
- Sessions have idle and absolute expiration limits and rotate after authentication.
- Logout invalidates the server-side session.
- Password and authenticator changes can revoke all other sessions and trusted devices.

## Sensitive Operations

The following operations require recent password and TOTP verification even on a trusted device:

- Change the administrator password.
- Replace the authenticator.
- View or regenerate recovery codes.
- Manage trusted devices.
- Export all data.
- Permanently delete all notes or empty the trash.

## Replacing The Authenticator

1. Verify the administrator password.
2. Verify the current TOTP code or an unused recovery code.
3. Generate and display a new TOTP secret.
4. Verify a code generated from the new secret.
5. Atomically activate the new secret and invalidate the old secret.
6. Generate replacement recovery codes and invalidate the previous set.
7. Revoke other sessions and trusted devices by default.

## Secret And Data Storage

- TOTP secrets are encrypted with AES-GCM using a master key stored as a Cloudflare Worker Secret.
- Passwords, session tokens, trusted-device tokens, and recovery codes are never stored in plaintext.
- Recovery codes are single-use and stored as hashes.
- Request bodies, note contents, credentials, cookies, tokens, and secrets must not appear in application logs.
- Application-level note encryption may be added to protect against a D1-only data leak; it is not a zero-knowledge design.

## Cloudflare Controls

- The application is served only over HTTPS on the production custom domain.
- Public preview deployments and the workers.dev route are disabled for production.
- API routes use strict origin checks, CSRF protection, request-size limits, and security headers.
- Cloudflare WAF and rate limiting protect authentication and sensitive endpoints.
- Cloudflare Turnstile is used as an adaptive control after suspicious or repeated failures, not as the primary authentication factor.

## Security Acceptance Criteria

- No unauthenticated route can return note metadata, note content, attachments, search results, revisions, or exports.
- No API exists for sharing, publishing, inviting users, or granting another account access.
- Initial setup cannot be claimed without the deployment setup secret.
- Initial setup cannot finish without a verified TOTP code.
- An unrecognized device cannot sign in without password and TOTP verification.
- A recognized, valid device can sign in with the password without another TOTP challenge.
- Revoking a device makes its token unusable immediately.
- Replacing TOTP makes the old secret and old recovery codes unusable immediately.
- Sensitive actions always require step-up authentication.
- Authentication data and note contents are absent from logs.
