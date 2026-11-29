# Photos App

## Architecture Decision Records

Product decisions live in `docs/adr/`. They describe product behavior, not implementation: code choices are left to the implementer, as long as the behavior in the ADRs holds.

- Related decisions are grouped into one ADR, each with an ID (`D2.4`) so it can be cited.
- **Each ADR file must be at most 1000 words.** Check with `wc -w docs/adr/*.md`. If an ADR can't fit, split it into a new ADR rather than exceeding the cap.
- Don't rewrite an accepted ADR. Add a new one that supersedes specific decision IDs, and update the old one's status line.
- Statuses: Proposed, Accepted, Superseded by ADR-NNNN, Deprecated. Individual decisions can carry their own status, e.g. `(Proposed)`.
- ADRs never refer to versions or releases (v1, v2, "later"). What ships when is a delivery decision, not a product decision.
- New ADRs start from `docs/adr/template.md` and are added to the index in `docs/adr/README.md`.
- Read the relevant ADRs before implementing a feature.
