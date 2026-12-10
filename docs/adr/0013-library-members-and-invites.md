# ADR-0013: Library members and invites

- **Status:** Accepted
- **Date:** 2026-12-09

## Context

A library usually belongs to a household (ADR-0010). Several people curate it together, and others only look. Its admins need a simple way to bring people in, and to take access away again, without the app sending email: a code read out over the phone, or a link in a family chat.

## Decisions

### D13.1 Members and roles

| Role | Can |
|---|---|
| **Admin** | Everything an editor can, plus scan indexed folders, change library settings, manage invites, members and roles, see the quota, and delete the library |
| **Editor** | Everything a viewer can, plus curate: triage, bulk edit, albums, trash, forget missing items, and manage share invite codes |
| **Viewer** | Browse and search the whole library, read-only, with full detail, and download originals |

- A library can have **several admins**, and always keeps **at least one**. The last admin can't leave or give up the role.
- Admins can change any member's role and remove any member. **Removing a member ends their access immediately**, including on devices where they're signed in.
- Members share one Inbox and one history. History shows **who made each change**, and undo works on any change (ADR-0004).
- When two editors change the same field, the later change wins, and both appear in history.
- **Only admins start scans** of a library's indexed folders, whether a first scan or a rescan for new and changed files (D2.3).
- **Only admins change library settings**, such as the default time zone and the hemisphere used for seasons.
- **Every member can download originals**, as stored, with their embedded metadata. Share-code viewers never can (D6.4).
- Where other ADRs say "the owner" acts on a library, this table decides which roles may.

### D13.2 Library invites

- A library's admins bring people in with **library invites**. Each invite can be **typed as a code** or **opened as a link**.
- Opening an invite link takes the person through sign-in, or sign-up if they have no account, and then **joins them to the library automatically**. Entering the code after signing in does the same.
- Each invite sets the **role** it grants, an **expiry** (seven days by default) and a **use limit** (one use by default, or unlimited).
- Admins see every invite with its role, expiry, uses and who joined with it, and can **revoke** any invite. Revoking an invite stops new joins, but doesn't remove people who already joined.
- An expired, revoked or used-up invite explains why it doesn't work. Opening an invite to a library the person already belongs to changes nothing.
- Codes are random, so they can't be guessed in practice, and repeated wrong attempts are slowed down.

### D13.3 Leaving a library

- An account's **settings list every library it belongs to**, with its role in each.
- Each has a **Leave** button. Leaving asks for confirmation, then ends access to that library immediately, including on other signed-in devices and for device passwords tied to it.
- The last admin can't leave (D13.1). The button explains that another admin must be appointed first.
- Changes a member made stay in the library, and history keeps showing who made them.
- Someone who left can rejoin only with a new library invite.

### D13.4 Members and share-code viewers are separate

- Library invites grant **membership**, with an account. Share invite codes (ADR-0009) show chosen albums to people **without** an account.
- A member viewer sees the whole library. A share-code viewer sees only granted albums, under D6.4.

## Alternatives considered

- **Member invitations by email:** rejected. Codes and links work without the app sending email, and can be shared any way.
- **Reusable invite links with no limits:** rejected as the default. A forwarded link would let anyone join.
- **Always single-use invites:** rejected. Inviting a whole family would mean one invite each.
- **A single owner per library:** rejected. The library would be stuck if its owner left or lost access.
- **Approval for each join:** rejected. The invite itself is the admin's approval.
- **Only admins download originals:** rejected. Members are people the admins trust with the library, and withholding originals would mean storing a second full-size copy of every photo for viewing.
- **Editors change library settings:** rejected. Settings change how every member sees dates.

## Consequences

- History records the acting account, so every entry is attributed.
- Any member can take full copies of the library's originals, including their location data, so admins invite only people they trust with them.
- Anyone holding an unexpired invite with uses left can join, so admins choose short expiries and low use limits for links shared widely.

## Open questions

- Whether ownership of share invite codes passes to another editor when their creator leaves.
- Whether downloads of originals are limited, for example by a quota per member.
