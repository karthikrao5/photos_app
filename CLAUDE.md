# Photos App

## Architecture Decision Records

Product decisions live in `docs/adr/`. They describe product behavior, not implementation: code choices are left to the implementer, as long as the behavior in the ADRs holds.

- Related decisions are grouped into one ADR, each with an ID (`D2.4`) so it can be cited.
- **Each ADR file must be at most 1000 words.** Check with `wc -w docs/adr/*.md`. If an ADR can't fit, split it into a new ADR rather than exceeding the cap.
- ADRs state the decisions in force as of their date, as plain statements of product behavior. Never write them as change notes or a changelog: no "now", "no longer", "is removed", "was changed to", upgrade or migration notes, or narration of what an earlier ADR said. History lives in git.
- Don't rewrite an accepted ADR. Add a new one that supersedes specific decision IDs (say so under each decision in the new ADR, e.g. "Supersedes D9.1."). Then mark the old ADR: append `(Superseded by ADR-NNNN)` to each superseded decision's heading and list it in the old ADR's status line. Make no other edits to the old ADR.
- Statuses: Proposed, Accepted, Superseded by ADR-NNNN, Deprecated. Individual decisions can carry their own status, e.g. `(Proposed)`.
- ADRs never refer to versions or releases (v1, v2, "later"). What ships when is a delivery decision, not a product decision.
- New ADRs start from `docs/adr/template.md` and are added to the index in `docs/adr/README.md`.
- Read the relevant ADRs before implementing a feature.
