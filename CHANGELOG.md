## [Unreleased]

### Changed

- With a summary, jumping to a prompt keeps it in history and puts the summary immediately after it. Without a summary, the prompt still opens for editing.

### Fixed

- Allow **Edit prompt** on the current prompt without switching branches first.
- Show each tool step with its saved results and jump after the whole step, including parallel calls. This prevents a successful tool from appearing interrupted after a jump. Existing branches stay unchanged.

## [0.1.0]

### Added

- Add `/tree`, a composer button, and a command-palette entry for browsing, filtering, folding, and labeling session branches.
- Fork from earlier entries, resume branch tips, or restore a prompt to the composer without sending it.
- Optionally summarize the departing path and insert its last complete assistant answer verbatim directly after the summary.
