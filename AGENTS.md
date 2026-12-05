# Gonggong Development Rules

- **TDD**: Write a failing test first, then implement. Run `pnpm check` before pushing, review the diff, and rerun any timed-out test individually instead of ignoring it.
- **Push policy**: Push small fixes/features directly to `gitlab main` and `origin main` once `pnpm check` is green. Confirm with the user before pushing DB migrations, releases, or large cross-package features.
- **Public repo safety**: Never commit internal domains, IPs, hosts, or credential names (keep them in internal ops / `.env.release`).
- **Language & i18n**: Write code, identifiers, and comments in English (comments only for "why"). Write UI copy in Chinese (matching existing UI terminology) with English entries in the module's `en.ts` / `en.rs` (use `'中文#ctx'` when one Chinese key needs different English translations). Never translate agent-facing text (prompts, tool descriptions/results).
- **Minimalism**: Avoid unused abstractions, error-masking fallbacks, and unrelated edits.
- **UI restraint**: No slogans, helper paragraphs, or secondary captions; if UI is unclear without them, fix the layout instead.
- **Dependencies**: Verify latest versions with `npm view` / `cargo search` and read current docs before adding dependencies.
