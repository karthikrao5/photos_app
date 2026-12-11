# Authentication and authorization

How people prove who they are (authentication), and what each of them may do (authorization). This page summarizes the decisions in ADR-0006, ADR-0009, ADR-0010, ADR-0011, ADR-0012 and ADR-0013. If it ever disagrees with an ADR, the ADR is right.

## Who can use the app

| Who | How they get in | Reaches |
|---|---|---|
| **Account** | Signs in through the identity provider | The web app: their libraries, or the choice to create or join one |
| **Library member**: admin, editor or viewer | An account that belongs to a library | That library, according to their role |
| **Device password** | A backup app sends it over WebDAV | Uploading into one library, nothing else |
| **Share-code viewer** | Opens a share link or types a share code | Only the albums their code grants, under `/s/` |
| **Server operator** | Has shell access to the deployment | Server commands for the whole installation |

## Authentication

### Accounts: an external identity provider

- Every installation signs in through an **OpenID Connect provider**: a hosted one such as Auth0, or one the operator runs, such as Authentik or Keycloak. The app has **no usernames or passwords of its own**.
- Sign-up, password resets, social sign-in, passkeys and second factors all happen at the provider. The provider must offer a second factor to everyone.
- **Anyone can sign up.** The first sign-in of a new identity creates an account, and the provider must have verified its email address.
- An account is tied to the provider's identity, not to the email address, so changing the email at the provider doesn't lock anyone out.
- A device stays signed in until its user signs out, or after **30 days without use**. Anyone can **sign out all their devices**.
- Every request is checked against the account's current state, so disabling an account or removing a member takes effect on the next request.
- Repeated failed attempts are slowed down, at the provider and at the app's own entry points.

*ADR-0011, D11.1 and D11.3*

### Device passwords: phone backup

- Backup apps upload over WebDAV, and WebDAV only sends a username and password. So an account creates a **device password** for each backup app, such as "Kim's iPhone".
- Each device password belongs to **one library** that the account can edit.
- It's shown **once** when created. The app stores only a form it can check against.
- It can **only upload**. It can't sign in to the web app, browse, curate or manage anything.
- The account sees each device password's label, library and last use, and can revoke any of them.
- A device password stops working when its account is disabled, or loses edit access to its library.

*ADR-0011, D11.4; ADR-0012, D12.3*

### Share codes: viewers without accounts

*D9.3–D9.5 and D6.4 are still Proposed.*

- An admin or editor creates a **share invite code** for one person, granting one or more albums, with an optional expiry.
- A viewer opens a link carrying the code, or types the code at `/s/`. They stay signed in on that device until the code expires or is deleted.
- Codes are random, and repeated wrong attempts are slowed down.
- Share-code access never depends on the identity provider, and never reaches pages outside `/s/`.

*ADR-0009, D9.3–D9.5*

### Server operator

There's no site-wide administrator account in the app. Tasks that affect the whole installation are documented commands, run by whoever has access to the deployment. *ADR-0011, D11.2*

## Authorization

### Library roles

| Role | In short |
|---|---|
| **Admin** | Runs the library: everything an editor can do, plus scanning folders, library settings, invites, members, roles, and deleting the library. A library can have several admins, and always keeps at least one |
| **Editor** | Everything a viewer can do, plus curating the library and managing share codes |
| **Viewer** | Browses and searches the whole library, read-only, with full detail, and downloads originals |

*ADR-0013, D13.1*

### What each role can do

✓ allowed · — not allowed

| Ability | Admin | Editor | Viewer | Share-code viewer |
|---|:-:|:-:|:-:|:-:|
| Browse the timeline, folders and albums | ✓ | ✓ | ✓ | granted albums only |
| Search the library | ✓ | ✓ | ✓ | — |
| Download originals | ✓ | ✓ | ✓ | — |
| See titles, captions, dates and people | ✓ | ✓ | ✓ | ✓ |
| See recognized people and the People view | ✓ | ✓ | ✓ | — |
| See tags, location, camera details and file paths | ✓ | ✓ | ✓ | — |
| See rejected and trashed items | ✓ | ✓ | ✓ | — |
| Curate: edit metadata, triage, bulk edit, undo | ✓ | ✓ | — | — |
| Create, edit and delete albums | ✓ | ✓ | — | — |
| Reject, trash and restore | ✓ | ✓ | — | — |
| Forget missing items | ✓ | ✓ | — | — |
| See photo analysis results and suggested tags | ✓ | ✓ | ✓ | — |
| Accept or hide suggested tags; see analysis progress and allowance | ✓ | ✓ | — | — |
| Switch photo analysis on or off; re-analyze the library | ✓ | — | — | — |
| Name, merge, move, remove and hide faces and face groups; confirm recognized people | ✓ | ✓ | — | — |
| Scan indexed folders, or rescan them for new files | ✓ | — | — | — |
| Change library settings, such as the default time zone | ✓ | — | — | — |
| Switch face recognition on or off | ✓ | — | — | — |
| Create device passwords for phone backup | ✓ | ✓ | — | — |
| Create, change and delete share codes | ✓ | ✓ | — | — |
| See storage usage and quota warnings | ✓ | ✓ | — | — |
| Create and revoke library invites | ✓ | — | — | — |
| Change members' roles, remove members | ✓ | — | — | — |
| Delete the library | ✓ | — | — | — |

*ADR-0013, D13.1; ADR-0010, D10.4; ADR-0006, D6.4; ADR-0016, D16.1, D16.2*

Every role sees **only the libraries it belongs to**.

### Any signed-in account, whatever its roles

- Create a library. It stays **pending** until the server operator approves it, and its creator becomes its first admin.
- Join a library with a **library invite**, as a code or a link. No approval is needed.
- Switch between their libraries.
- Sign out all their devices.
- See and revoke their own device passwords.
- **Leave a library:** Settings lists every library the account belongs to, with its role, and a Leave button that asks for confirmation. The last admin can't leave until another admin is appointed. Rejoining needs a new library invite.

*ADR-0010, D10.2–D10.3; ADR-0013, D13.2–D13.3*

An account that belongs to no library can do only the first two.

### Server operator commands

| Command | Notes |
|---|---|
| List server actions | Open ones, oldest first, each with its kind and status (open, done or declined): libraries awaiting approval and backup problems |
| Approve or decline a pending library | Shows the library's name and its creator's email address, and resolves its server action |
| Change a library's storage quota | The deployment's default may be unlimited |
| Disable or re-enable an account | Ends its sessions and device passwords |
| Relink an account to a new identity | For a replaced provider, or someone who lost access to their identity |
| Back up now, show backup status, restore | Backups cover the whole installation. Libraries have no backup settings, and no screen in the app shows backups |

- No command shows a library's photos, metadata, albums or share codes.
- Anyone with direct access to the server or database could still read the data. The app just offers no way to do it.

Usage and examples: [docs/operations/server-commands.md](operations/server-commands.md).

*ADR-0011, D11.2; ADR-0012, D12.7; ADR-0010, D10.5*

## How people join

| Mechanism | Who creates it | Grants | Defaults |
|---|---|---|---|
| **Library invite**, a code or link | Admins | Membership with a chosen role. Opening the link signs the person in, or up, and joins them automatically | Expires after 7 days; one use, or unlimited |
| **Share invite code** | Admins and editors | View-only access to chosen albums, without an account | Optional expiry |

*ADR-0013, D13.2; ADR-0009, D9.3*

## How access ends

| Event | Effect | Takes effect |
|---|---|---|
| Member leaves the library | They lose the library, and their device passwords for it stop working | Next request |
| Admin removes a member | The member loses the library, and their device passwords for it stop working | Next request |
| Editor or admin demoted to viewer | Can't curate. Their device passwords for the library stop working | Next request |
| Server operator disables an account | All sessions and device passwords end, and the account can't sign in | Next request |
| Device password revoked | Uploads with it are refused | Immediately |
| Library invite revoked, expired or used up | Nobody new can join with it. Members who already joined stay | Immediately |
| Share code deleted or expired | The viewer is shut out, even mid-visit | Next request |
| Signed out of all devices | Every session for the account ends. Device passwords keep working | Immediately |

## Isolation between libraries

- No screen, search, link, export or error ever reveals another library's photos or metadata, or even that they exist.
- **The database enforces this itself**, so a single faulty query can't cross libraries.
- Duplicate detection, storage and quotas work within one library.
- **How it's checked:** an automated audit signs in as a member of one library and sends every library route, media URL, WebDAV path and share viewer route the ids of another library's photos, albums, invites and uploads. Each request must answer without a trace of the other library, change nothing in it, and log none of its names (`apps/api/test/db/audit.test.ts`).

*ADR-0010, D10.5*

## Exposure to the internet

- Any installation may be reachable from the internet as a whole. Nothing depends on a private network.
- Share pages live under their own address space, `/s/`. An operator can still choose to keep everything except share pages behind a VPN.

*ADR-0011, D11.5; ADR-0006, D6.2*

## Not yet decided

- **Download limits:** whether downloads of originals are limited, for example by a quota per member (ADR-0013).
- **Notifications:** whether server actions notify whoever runs the server (ADR-0011).
- **Getting data out:** how admins take a whole library elsewhere, with originals in bulk and curated metadata (ADR-0010).
- **Second factor:** whether library admins can require one of their members (ADR-0011).
