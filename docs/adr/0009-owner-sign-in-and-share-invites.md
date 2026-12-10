# ADR-0009: Owner sign-in and share invite codes

- **Status:** Accepted (D9.1–D9.2 superseded by ADR-0011; D9.3–D9.5 Proposed)
- **Date:** 2026-12-08

## Context

ADR-0006 requires a single owner login (D6.1) and keeps share pages separable from the owner interface (D6.2). It left open how the owner signs in, and planned secret share links with an optional password (D6.3).

Two needs refine this:
- The owner wants a built-in password login, with the option to move sign-in to an external identity provider they already run for other self-hosted apps.
- Shared albums should not be open to anyone holding a URL. The owner wants to grant access to specific people, and take it away from one person without affecting the others.

## Decisions

### D9.1 Built-in owner sign-in (Superseded by ADR-0011)

- On first run, before the library can be used, the app asks the owner to **create a password**. After that, the setup screen is gone.
- Every owner page requires sign-in. Signing in from a device keeps it signed in until the owner signs out, or after 30 days without use.
- The owner can **change the password** and **sign out all devices**.
- Repeated failed sign-ins are slowed down.
- There is no email-based recovery. A forgotten password is reset with a documented command run on the server, which only someone with access to the deployment can do.

### D9.2 External identity provider (Superseded by ADR-0011)

- Owner sign-in can be **delegated to an external identity provider** using a standard protocol (OpenID Connect), instead of the built-in password.
- There is still **exactly one owner**: only the configured identity from the provider is let in, and every other identity is refused. This does not add users or roles (ADR-0001, D1.1).
- While an external provider is configured, the built-in password sign-in is turned off, so it can't be a weaker way in. The server-side reset command remains as the recovery path.
- Changing how the owner signs in never affects the library, curation or share invites.

### D9.3 Share invite codes (Proposed)

Supersedes D6.3.

- The owner shares albums by creating an **invite code for one person**, with a label (e.g. "Mom").
- A code grants access to **one or more albums**. The owner can change which albums it grants.
- A code can have an optional **expiry date**.
- **Deleting a code removes that person's access immediately**, including anyone currently viewing with it. Other codes are unaffected.
- The owner sees every code with its label, albums, expiry and when it was last used.

### D9.4 Redeeming a code (Proposed)

- A viewer gets in **either by opening a link** that carries their code **or by typing the code** on the share entry page under `/s/`.
- Codes are random, so they can't be guessed in practice, and repeated wrong attempts are slowed down.
- A viewer stays signed in on that device until the code expires or is deleted. Viewers never create accounts.
- Viewers see only the albums their code grants, under the rules in D6.4.

### D9.5 Viewer access is separate from owner access (Proposed)

- A viewer can never reach owner pages or owner data, whatever code they hold.
- Shared albums never require the owner's sign-in or depend on the owner's identity provider.
- Everything a share page loads stays under the share address space (D6.2). A deployment can then expose shared albums publicly with a single rule while keeping the owner interface private.

## Alternatives considered

- **Password in the deployment configuration instead of a setup screen:** rejected. Changing it would mean redeploying.
- **Built-in password alongside an external provider:** rejected. The password would become the weakest way in.
- **Secret links (D6.3):** superseded. Anyone holding the URL could view, and access couldn't be taken away from one person without breaking it for everyone.
- **One code per album:** rejected. It can't remove one person's access, or show who is using it.
- **Viewer accounts:** rejected. Account management for family viewers is more than the need, and it conflicts with D1.1.

## Consequences

- The owner's password is part of the database, so restoring a backup (ADR-0007) restores it too.
- Viewer access is checked against its code on every visit, so deleting a code takes effect without waiting for sessions to run out.
- D6.5 still applies: the decision on how the app is exposed to the internet must be made before D9.3–D9.5 are accepted.
- Invite codes depend on albums (ADR-0005, D5.1).

## Open questions

- Whether the owner sees per-code viewing history beyond "last used".
