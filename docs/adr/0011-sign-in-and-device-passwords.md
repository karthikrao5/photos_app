# ADR-0011: Sign-in and device passwords

- **Status:** Accepted
- **Date:** 2026-12-09

## Context

The app serves many accounts (ADR-0010) and is reachable from the internet. Internet-facing sign-in needs a second factor, passkeys and protection against repeated attempts, and handling passwords safely is specialist work.

Phone backup over WebDAV (ADR-0012) needs a way for a backup app to sign in. Such apps only send a username and password, and can't complete a browser sign-in.

## Decisions

### D11.1 Every installation signs in through an identity provider

Supersedes D9.1 and D9.2.

- Every account signs in through an **external identity provider** over OpenID Connect, in every installation. The app has **no usernames or passwords of its own**.
- Any standard provider can be configured: a hosted one such as Auth0, or one the operator runs, such as Authentik or Keycloak.
- Sign-up screens, password resets, social sign-in, passkeys and second factors are the provider's.
- The first sign-in of a new identity **creates an account** (ADR-0010, D10.2). The provider must have verified the identity's email address.
- An account is tied to the provider's identity, not to the email address, so changing the email at the provider doesn't lock the person out.

### D11.2 Server commands and server actions

Tasks that affect the whole installation have no screen in the app. Whoever runs the server performs them with documented commands, which only someone with access to the deployment can run:

| Command | Does |
|---|---|
| List server actions | Open ones, oldest first. Resolved ones on request |
| Approve or decline a pending library | ADR-0010, D10.3. Shows the library's name and its creator's email address |
| Change a library's storage quota | ADR-0010, D10.4 |
| Disable or re-enable an account | Ends its sessions and device passwords, and stops it signing in |
| Relink an account to a new identity | For a replaced provider, or a person who lost access to their identity |
| Back up now, show backup status, restore | ADR-0012, D12.7 |

- Anything waiting on whoever runs the server is recorded as a **server action**, with its kind, what it concerns, when it was raised, and a **status** of open, done or declined:

  | Kind | Raised when | Resolved when |
  |---|---|---|
  | Library approval | A library is created | It's approved (done) or declined (declined) |
  | Backup problem | A backup fails or is overdue, or originals lose their protection | A later backup succeeds, or protection is restored |

- Resolved actions record when, and by which command, they were resolved.
- No command or server action shows a library's photos, metadata, albums or share invite codes (ADR-0010, D10.5).

### D11.3 Sessions

- A signed-in device stays signed in until the person signs out, or after 30 days without use.
- Anyone can **sign out all their devices**.
- Each request is checked against the account's current state. Disabling an account, or removing a member from a library, takes effect on the next request, not when the session runs out.
- Repeated failed attempts are slowed down, at the provider and at the app's own entry points.

### D11.4 Device passwords for phone backup

- Each account can create **device passwords** for backup apps, each with a label (e.g. "Kim's iPhone") and tied to **one library** that the account can edit.
- A device password is shown **once** when created. The app keeps only a form it can check against, never the password itself.
- The account sees each device password with its label, library and when it was last used, and can **revoke** any one, which takes effect immediately.
- A device password works **only for uploading** (ADR-0012, D12.3). It can't sign in to the web app, browse the library, change curation or manage anything.
- A device password stops working when its account is disabled or loses edit access to its library.

### D11.5 Internet exposure

Supersedes D6.1 and decides D6.5.

- Any installation may be **reachable from the internet**, as a whole. Nothing is designed to depend on a private network.
- This is allowed because sign-in goes through a provider that offers a second factor and passkeys, and slows down repeated attempts. The provider must offer a second factor to everyone.
- Share pages stay under their own address space (D6.2). An operator may still choose to keep everything except share pages behind a VPN, but nothing requires it.

## Alternatives considered

- **Built-in passwords, for some or all installations:** rejected. Storing passwords, sending reset emails and running a second factor safely is the provider's job, and a second sign-in method would be the weakest way in.
- **Keeping the app LAN-only by default:** rejected. People expect to reach their photos from anywhere.
- **Letting backup apps use the web sign-in:** not possible. WebDAV clients only send a username and password.
- **One password per account for all devices:** rejected. A lost phone would mean changing it everywhere, and a leaked password could do more than upload.
- **A log line as the only record of pending work:** rejected. Logs roll away, and can't show what is still open.
- **Matching accounts by email address on every sign-in:** rejected. Anyone controlling that address at another provider could take over the account.

## Consequences

- Running the app always needs an identity provider, so the README documents setting one up, including a small self-hosted one for home installations.
- With the provider offline, nobody can sign in, but signed-in devices, share pages and phone backup keep working.
- Invite-code viewer access stays separate from account sign-in (ADR-0009, D9.5).

## Open questions

- Whether library admins can require a second factor of their members.
- Whether server actions also notify whoever runs the server, for example by email or webhook.
