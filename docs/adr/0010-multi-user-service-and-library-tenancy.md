# ADR-0010: Multi-user service and library tenancy

- **Status:** Accepted
- **Date:** 2026-12-09

## Context

The app is a multi-user service that anyone can run on their own server or on a cloud server. People sign up, create a library for their household, and bring others into it, as they would with any hosted photo service.

With several people on one installation, one person's photos must never be visible to another unless deliberately shared.

## Decisions

### D10.1 One app, wherever it runs

- The app has **the same features wherever it's deployed**: on a home server, a rented server or a cloud platform.
- Where it runs changes only infrastructure choices made in the deployment's configuration: where uploaded originals are stored (ADR-0012, D12.5), whether a folder of existing photos is indexed (D12.1), which identity provider is used (ADR-0011), and the default storage quota (D10.4).

### D10.2 Accounts and libraries

Supersedes D1.1.

- A **library** holds photos, curated metadata, albums, history, settings and share invite codes. Everything belongs to exactly one library.
- Anyone can **sign up** through the identity provider (ADR-0011). A new account belongs to no library, and is offered two choices: **create a library**, or **join one** with a library invite (ADR-0013, D13.2).
- An account can belong to several libraries, and switches between them. An account with no library can only create or join one.
- The scale target (D1.2) applies to each library.

### D10.3 Creating a library needs approval

- A newly created library is **pending** until approved by whoever runs the server, with a documented server command (ADR-0011, D11.2). Its creator sees that it's waiting for approval.
- A pending library can't hold photos or members. A declined one is removed, and its creator can request again.
- An approved library's creator becomes its first admin (ADR-0013, D13.1).
- Joining an existing library with an invite needs no approval.

### D10.4 Storage quotas

- Each library has a **storage quota** for its originals. The deployment sets the default, which may be unlimited, and a server command changes it for one library (ADR-0011, D11.2).
- Admins and editors see usage, and get a warning when the quota is nearly full.
- **When a library is over quota, new uploads are refused.** Nothing is ever deleted to make room, and curation keeps working.
- There is no billing. Quota tracking is what billing would be built on.

### D10.5 Libraries are isolated from each other

- No screen, search, link, export or error message ever reveals another library's photos, metadata, or the fact that they exist.
- Isolation is enforced by the database itself, not only by application code, so a single faulty query can't cross libraries.
- Duplicate detection, storage and quotas work within one library. Identical files in two libraries are stored and counted twice, so one library can never learn what another holds.
- There is no site-wide administrator in the app. Seeing a library's contents always requires being a member.

## Alternatives considered

- **Invite-only accounts created by a site administrator:** rejected. People expect to sign up and start a library themselves.
- **A site-wide operator role with an admin page:** rejected. Approvals and quotas are rare enough for server commands, and no account in the app has power over every library.
- **Library creation without approval:** rejected. Anyone who can sign up could fill the operator's storage.
- **Different features for self-hosted and cloud installations:** rejected. Two variants to build and test.
- **Isolation in application code only:** rejected. A single missing filter would show one family's photos to another.
- **A separate database per library:** rejected. Migrations and connections multiply with every library.

## Consequences

- Every record, generated file, job, library invite and share invite code carries its library.
- Anyone with an identity at the provider can create an account, but only approved libraries hold photos, so storage use stays under the server operator's control.
- Backups (ADR-0007) cover every library together. Restoring one library on its own is not supported.

## Open questions

- **Pending requests:** how whoever runs the server learns that a library is waiting for approval.
- **Deleting:** how an admin deletes a library and its uploaded originals, including any grace period.
- **Getting data out:** how admins take a whole library elsewhere, with its originals in bulk and its curated metadata, since only the server operator can reach database backups. This has to be settled alongside D7.4.
