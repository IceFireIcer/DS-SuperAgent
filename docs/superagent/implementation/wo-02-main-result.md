# Verifying a result against its original Main

[#264](https://github.com/IceFireIcer/DS-SuperAgent/issues/264) · WO-02 · R02 · T01

## Reproduction

On `dev` at `2c6cb9c6`, delegate one marked file from each of the default Main
and two named conversations. Restart after acceptance, switch conversations,
then check each Main transcript, Router input and result receipt. All three
Workers verified their files. The first named Main had no final reply because
its work notification omitted the conversation ID when opening Main.

After passing that ID, the default history page showed all three replies.
Its scan continued past the numbered messages into the named conversations.
Once the page was isolated, the named Main showed the right answer but its
Router still received no ready report. The result check was reading the
default Main's state, update command and message.

## Regression checks

- The original WorkBrief's Session link identifies the logical Main. The
  command and message come from that conversation. Each Router receives its
  own report and each Ticket has one sent result containing its Main's words.
- A mock GitHub issue from Bob completes first. Alice's desktop Main rolls
  over during its result turn. Repeated wakes while Alice waits produce no
  desktop result. Main rolls over again after replying. A new Host reads the
  completed reply from the middle generation and sends it to Alice. Both
  Workers report twice and receive the same report ID on replay.
- A third Host reconciles the unknown desktop receipt with the original key.
  Repeating reconciliation and waking the dispatcher leaves the channel at
  one send per request, including Bob's previously confirmed send.
- A direction change during the turn previously left a stale answer in Main.
  A missing source policy or replaced handoff still allowed a queued send.
  These cases now discard the stale answer or block the send. Separate cases
  cover an old Assignment, superseded report, foreign Session, changed Session
  ownership after rollover, changed request version and revoked actor.
- With an expired report claim, five wakes during a delayed reply used to
  exhaust the next Host's reconciliation budget. Deferring the claim now
  preserves that budget and the original report reaches its requester.
- Revoking the requester after a lost receipt used to let the channel attempt
  reconciliation. The receipt now stays unknown until the requester is
  authorized again. Reconciliation then uses the original key.
- A Worker handing back a follow-up still notifies Main of the waiting state.
  The prior direction's report cannot become the result of that follow-up.

Run from `superagent/` with dependencies installed.

```sh
npm run build
node --test test/router-ownership.test.mjs test/main-result.test.mjs test/main-followup.test.mjs
```

Local checks used temporary SQLite storage, native DSH Sessions, a mock model
and a recording delivery channel on Windows. Host restarts reopen the same
data under a new lease after a clean shutdown. The interrupted claim is
simulated in SQLite. No live channel was contacted.
