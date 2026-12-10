# ADR-0006: Access and sharing

- **Status:** Accepted (D6.1 superseded by ADR-0010 and ADR-0011; D6.3 superseded by ADR-0009; D6.4 Proposed; D6.5 superseded by ADR-0011)
- **Date:** 2026-11-29

## Context

The owner interface is for one person on a private network. The owner also wants to share albums with friends and family who don't have accounts, which means part of the app would face the public internet.

How to expose it is undecided: the whole app behind a reverse proxy, or only the share pages public with the owner interface on a LAN or VPN. The design keeps both options open.

## Decisions

### D6.1 The owner interface is private (Superseded by ADR-0010 and ADR-0011)

- A single owner login protects every owner page.
- The owner interface is designed to be reachable only on a private network (LAN or VPN), not the internet (see D6.5).

### D6.2 Keep the public surface separable

- Share pages are served under their own address space (e.g. `/s/...`), separate from the owner interface.
- A deployment can then expose share pages publicly while keeping the owner interface private, or expose both.
- Nothing in the owner interface may depend on being publicly reachable.

### D6.3 Share links (Proposed)

- The owner can create a **secret link** to an album, with an optional **expiry date** and **password**.
- Links can be **revoked** at any time, taking effect immediately.
- The owner sees all active links, their albums and expiries.
- Links are **view-only**: no editing, commenting, uploading or browsing outside the shared album.

### D6.4 What viewers may see (Proposed)

| Shown | Never shown |
|---|---|
| Photos (as previews) | Tags |
| Titles and captions | GPS or location |
| Dates (approximate as entered) | Rejected or trashed items |
| People's names | File paths, camera details, other extracted metadata |
| | Downloads of any kind |

### D6.5 Exposure decision (Superseded by ADR-0011)

To be decided before share links are accepted. If the owner interface becomes internet-facing, owner authentication must first gain a second factor or passkeys, plus rate limiting.

## Alternatives considered

- **Public share links from the start:** rejected. Public exposure brings security work that the private owner interface doesn't need.
- **Downloads (stripped copies or originals):** rejected. View-only is the intended experience.
- **Showing tags to viewers:** rejected. Tags are often private working labels (e.g. "to-delete").

## Consequences

- D6.2 holds even while no share pages exist, so sharing can be added without restructuring.
- Hiding GPS covers every image a viewer receives: previews served to viewers must have embedded location data removed.
- Since viewers see people but not tags, the separate People field (ADR-0003) is required, not cosmetic.
