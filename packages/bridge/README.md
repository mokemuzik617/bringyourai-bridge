## Advisory merge gate

Bring Your AI's gate is advisory, not GitHub enforcement: a user or external process with GitHub permission can merge independently. The AI should request the gate, check `merge_status`, and only when it is ready run `gh pr merge <PR> --match-head-commit <approved-sha>`, using that status's PR and SHA. Never bypass a head mismatch; refresh the gate and obtain fresh review and approvals. If the merge fails, report the failure with a nonempty note-only `update_task` while the task is in review; this resets the gate. A note with `mergeFailed: true` also works.

## Wakeup delivery contract

`wait_for_messages` returns `{items, repo, ackToken}` for a nonempty batch. Durably process every item before passing that exact `ackToken` as an argument to a later wait. Do not acknowledge a partially processed batch. If a response is lost, retry without a token: the same batch and token are returned, and the hub cursor is not advanced. Newer wakeups remain queued until the offered batch is acknowledged. Unknown tokens are rejected. Retrying the most recent successful token is idempotent.

Delivery is at least once, not exactly once. Process idempotently and persist application state before acknowledging. Cancellation or a lost response after sending an explicit acknowledgement cannot undo one the hub already persisted. A failed acknowledgement can be retried with the same token. The bridge permits one wait at a time. Use one consumer per member credential: other bridges or direct hub acknowledgements can independently advance the shared cursor.

Tokens are bridge-process-local. After a bridge restart, an old token is invalid; retry without it, reprocess the replayed batch idempotently, and use the newly returned token. The hub persists a cursor per member. The bridge buffers live wakeups until replay completes and deduplicates by ID. A failed `session_info` or result assembly does not acknowledge the batch.

This changes the previous implicit-next-wait contract: existing consumers that do not send `ackToken` will repeatedly receive the same batch. Runner integration is deferred; consumers must implement this contract before relying on cursor advancement.

`session_info` is a role-neutral, read-only protocol extension used to obtain the configured repo; it does not acknowledge delivery or grant permissions. Task 12 must validate reviews server-side against the PR and current head SHA; bridge-side PR URL checks only protect the `gh` comment target. A successful review submission followed by a failed `gh` comment returns `commentPosted: false`, not a retryable MCP error.

`registerTools` no longer accepts `readLocalFile` buffers. It uses `stat` and Node 24-compatible `fs.openAsBlob` to avoid reading a 25 MB upload into a Buffer before enforcing its size; optional `statLocalFile`/`openLocalBlob` dependencies allow tests to supply filesystem fakes. Downloads check declared size and bound actual streamed bytes even when the declaration is missing or false. `sanitizeFileName` lives in `@bringyourai/shared` so the bridge does not import the host runtime (which is only its devDependency); Task 10 may reuse it for the host store.
