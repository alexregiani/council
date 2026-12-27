# Security and data handling

**Do not give Council workers credentials, signing authority, customer accounts, production access or live spending tools.** Reports are advisory. Treat source files, peer text, suggested code and generated documents as untrusted.

## Reporting an issue

Use the private **Report a vulnerability** option on the [repository security page](https://github.com/alexregiani/council/security) if available. If private reporting is disabled, request a private contact channel from the maintainer without describing the vulnerability publicly. Include the affected revision, runtime and operating system, scope, expected and observed behavior and a minimal synthetic reproduction. Never post client files, account identifiers, provider conversations, credentials, signed URLs, financial records or private evidence.

For a suspected exposure, stop dispatch and automatic recovery for the affected run. Preserve restricted copies of the original logs and external receipts. Inform the designated owner, reconcile access and charges independently, and rotate any exposed credentials through their issuing service. Investigate with a synthetic copy. Resume only after the operator verifies containment and the fix. An unexplained gap requires investigation. It does not identify intent or the responsible party.

## Required operating boundary

- Use a dedicated controller and a separate worker identity for each participant. Deny access to the controller's filesystem, agent configuration, credentials, scoring keys, other conversations and audit writer. Limit tool, file and network access to the assigned task. Treat direct full-access T3 sessions as unsuitable for confidential work.
- Before any protected run, validate the isolation, spend enforcement, request attribution and separate audit storage described in [the deployment guide](./GATEWAY.md) or [the custom gateway contract](./OPERATIONS.md#isolation-and-accounting-contract). Local permissions, hashes and write-once file creation can detect many edits. An administrator with write access can replace both data and local checks. Preserve a separately controlled, append-only copy of digests, events, enrollment and approvals.
- Review the installed CLI, skills, provider settings and gateway against the approved revision before use. Verify actual provider access and data handling settings. Exclude secrets and real customer material from development, CI, issue reports and public examples. Run candidate code only after independent review in a disposable environment without production access.
- Keep output rendering and file opening separate from action authorization. Inspect attachments, URLs, code, spreadsheet formulas, instructions and proposed financial transactions before any use. Approval belongs to the designated human owner.

### Gateway custody

The controller has spending authority up to the approved limits. Keep its private key inaccessible to untrusted tools and participants. Run the broker with a separate OS identity, network policy, provider credentials and no controller mounts. Never put provider keys or the broker directory on a participant machine. Isolate the T3 host from private answer keys and the independent evidence store. Preserve and compare signed ledger heads outside the broker. A privileged owner can restore an earlier database or replace local evidence. A valid signature cannot establish factual accuracy or provider honesty.

## Retention and access

Council retains case material locally until the operator removes it. There is no automatic retention expiry. Ignoring `cases/` in Git does not encrypt it. Reports, HTML, metrics, exports, debug output, dashboards, alerts, temporary folders, T3 history, provider records, private grading files, snapshots, backups and gateway logs can all contain sensitive data.

Before collecting live data, record an accountable owner, purpose, approved recipients, storage region, access list, retention period and deletion date for each copy. Without that plan, restrict use to disposable synthetic data. Minimize inputs and redact identifiers before dispatch. Encrypt storage and transport. Limit raw evidence and label access to authorized custodians. Record exports, access and deletion independently.

At the approved expiry, reconcile the case inventory with the custodian and remove authorized copies from primary storage, exports, histories and backup rotation according to that plan. Confirm any third-party retention separately. Pause deletion for unresolved incidents or required holds. Retain only approved de-identified summaries for publication. Never silently prune failed trials or replace evidence inside an active study.
