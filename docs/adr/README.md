# Architecture Decision Records

These records capture the **product-level** decisions for the photos app: what it does, what it promises, and what it deliberately leaves out. Implementation (languages, frameworks, schemas, APIs) is left to the implementer, as long as the behavior described here holds.

Related decisions are grouped into one record, each with a short ID (e.g. `D2.3`) so it can be cited and superseded on its own. Each record is capped at 1000 words (see `CLAUDE.md`).

| ADR | Title | Status |
|---|---|---|
| [0001](0001-product-scope-and-audience.md) | Product scope and audience | Accepted |
| [0002](0002-originals-and-ingest.md) | Originals are read-only; ingest by indexing in place | Accepted |
| [0003](0003-metadata-model.md) | Metadata model: extracted vs curated | Accepted |
| [0004](0004-curation-workflows.md) | Curation workflows: Inbox, triage, bulk edit, reject and trash | Accepted |
| [0005](0005-organization-and-browsing.md) | Organization and browsing: albums, folders, timeline, search | Accepted |
| [0006](0006-access-and-sharing.md) | Access and sharing | Accepted |
| [0007](0007-data-durability.md) | Data durability and portability | Accepted |
| [0008](0008-video-and-live-photos.md) | Video and Live Photos | Proposed |
| [0009](0009-owner-sign-in-and-share-invites.md) | Owner sign-in and share invite codes | Accepted |
| [0010](0010-multi-user-service-and-library-tenancy.md) | Multi-user service and library tenancy | Accepted |
| [0011](0011-sign-in-and-device-passwords.md) | Sign-in and device passwords | Accepted |
| [0012](0012-uploaded-originals-and-phone-backup.md) | Uploaded originals and phone backup | Accepted |
| [0013](0013-library-members-and-invites.md) | Library members and invites | Accepted |
| [0014](0014-originals-folder-and-folder-upload.md) | Originals folder and folder upload | Accepted |
| [0015](0015-photo-analysis.md) | Photo analysis | Accepted |
| [0016](0016-faces-places-and-natural-language-search.md) | Faces, places and natural-language search | Accepted |

## Conventions

- **Status:** `Proposed` (direction agreed, not yet binding), `Accepted` (binding), `Superseded by ADR-NNNN`, or `Deprecated`. A decision inside an ADR can carry its own status, e.g. `### D6.3 Share links (Proposed)`, and the ADR's status line notes the exceptions.
- **No versions:** ADRs track decisions over time, not releases. Don't mention v1, v2 or release plans; which decisions ship in which release is a delivery concern.
- **Changing a decision:** add a new ADR that supersedes the specific decision IDs, and update the old record's status line.
- **Scope:** questions about *how* to build something don't belong here.
- **New records:** copy [template.md](template.md).
