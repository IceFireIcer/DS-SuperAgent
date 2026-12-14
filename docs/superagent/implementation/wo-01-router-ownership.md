# Router ownership across Main switches and restarts

[#263](https://github.com/IceFireIcer/DS-SuperAgent/issues/263) · WO-01 · R01 · T01

## Reproduction

On `dev` at `7d6c9f3e`, queue six marked notifications for Router A, B, a second
authority on B, a new Session for B, then A again. The first two belong to A.
All six reached the model in one turn on A. The queue checked size and tool
count without checking who owned the next notification.

Even after separating the queue by Session, a second failure remained. Delegate
`note-0.txt`, `note-1.txt` and `note-2.txt` from the default Main and two new
conversations. Stop after acceptance, reopen the Engine and native runtime on
the same data, open the last conversation and drain dispatches. Its Router saw
all three requests. The other two histories contained planning but no dispatch.
Opening a Main had overwritten the runtime's shared Router destination.

## Regression checks

- Each Ticket now resolves its Router through its saved WorkBrief. Refreshing
  each Main shows only its own Ticket, report and verified file. Switching again
  before completion leaves the default Main's ready notice in its own Router.
- The six markers now arrive in groups `[1, 2]`, `[3]`, `[4]`, `[5]`, `[6]`. A different
  physical Session, a different authority or missing scope ends a batch. The
  existing seven-tool and 100,000-byte limits and per-notice retries still apply.
- Two items in one Main plan with different Mandate scopes previously shared
  a dispatch turn. They now run separately. Holding one conversation's dispatch
  open used to block confirmation of the other dispatch. The dispatcher now
  checks ownership before claiming a batch, so the completed receipt is durable
  while the second turn is still waiting.
- Two source authors sharing a receiver and thread previously shared a turn.
  They now get separate turns on the standalone Router. Inferred intake also
  stays there. Two proactive CI events each keep their own Router history and
  reopening the Host preserves the saved binding.

Run these checks from `superagent/` with dependencies installed.

```sh
npm run build
node --test test/router-ownership.test.mjs test/native-runtime.test.mjs test/execution.test.mjs test/main-parallel-delegation.test.mjs test/product-github-proactive.test.mjs
```

Local coverage used Windows, temporary SQLite state, native DSH Session logs,
the mock model and a simulated GitHub transport. It did not exercise live
channels or other operating systems. Non-default Main reply verification and
exactly-once delivery belong to WO-02. Different Session IDs exercise the batch
boundary without performing a Router rollover.
