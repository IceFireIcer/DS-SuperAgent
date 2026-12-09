# Native DSH Sessions as the Main conversation surface

## Problem Statement

DS SuperAgent currently presents Main conversations through its own conversation index and product history while DSH already provides native Agent Sessions, session creation, navigation and persisted event history. The product consequently maintains overlapping conversation identity and message-history paths. The product's native Session controller is also isolated from the normal product surface, so the DSH new-session action is unavailable outside the narrowly scoped Classic Agent mode. The existing Main conversation `+` action is currently rejected by a client endpoint allowlist before the request reaches the Host.

Users want one native DSH Session surface for creating, finding and switching conversations. Every user-created Session in the product profile should become a SuperAgent Main conversation, and eligible pre-existing DSH Sessions should be adopted without replacing their identity or copying their history. Main must continue to own user communication and route new input through the product Engine so Router, work ownership, authorization and durable receipts remain correct.

## Solution

Use DSH's documented native Agent Session APIs and existing DSH conversation interface as the single user-facing creation, navigation and transcript surface for product conversations. Every new Session created inside the DS SuperAgent product profile becomes a Main conversation. The Engine establishes or retrieves its durable logical Main identity and Router association before accepting Main input.

Automatically adopt ordinary existing user Sessions from the product's isolated DSH profile when their canonical working directory matches the current authorized work directory. Keep each adopted Session ID and its DSH event history. Do not inspect or modify the user's separate `~/.dsh` data. Keep Router, Worker and other product-internal Sessions hidden. Represent a logical Main once in the native list even when context rollover moves it to a newer physical DSH Session.

New messages from Main Sessions continue through the product's authorized Main command path and DSH Agent loop, with the current Main model and instructions. DSH Session events become the authoritative source for transcript bodies. The Engine retains only the durable product facts needed for logical Main identity, Router association, authorization, work links, command receipts, status, attachments and recovery. When no native Session or authorized work directory is available, refuse Main creation and explain the missing condition. Do not silently create a product-history-only Main.

When an eligible Session has a turn in flight during adoption, register its Main association immediately and allow that turn to reach its existing terminal outcome. Hold subsequent inputs for that conversation until the in-flight turn has settled. Process held and later input through the Main pipeline using the current Main configuration.

## User Stories

1. As a desktop user, I want to create a Main conversation with DSH's native new-session action, so that the product has one conversation creation path.
2. As a desktop user, I want the existing SuperAgent new-conversation action to create the same kind of DSH-backed Main conversation, so that the familiar entry point does not create a second conversation model.
3. As a desktop user, I want every newly created user Session inside the product profile to receive a logical Main identity and Router association, so that it can participate in the product workflow immediately.
4. As a user, I want to browse and switch Main conversations in the native DSH session interface, so that I do not need a parallel SuperAgent conversation list.
5. As a user, I want switching conversations to retain each Main's current state and work associations, so that viewing another conversation does not stop or detach ongoing work.
6. As a user, I want eligible existing Sessions in the product profile to appear as Main conversations automatically, so that I can continue them without manually recreating their history.
7. As a user, I want adoption to preserve each eligible Session ID and its complete DSH event history, so that the conversation remains continuous and does not acquire a duplicate transcript.
8. As a user, I want automatic adoption to be limited to the product's isolated DSH profile, so that unrelated sessions in my personal DSH home are not read or changed.
9. As a user, I want adoption to include only Sessions whose canonical working directory equals the current authorized work directory, so that Session history does not grant access to another directory.
10. As a user, I want Sessions associated with Router, Workers, internal execution or product services to stay hidden from my ordinary conversation list, so that internal execution contexts are not mistaken for chats.
11. As a user, I want each logical Main to appear once after context rollover, so that internal Session generations do not clutter the native list.
12. As a user, I want new messages in an adopted or newly created Main to run through Main's product command path, so that Router intake, work links, authorization and receipts remain enforced.
13. As a user, I want Main to use its currently configured model and instructions after adoption, so that an old Session's former Agent preset does not silently govern new product work.
14. As a user, I want an already running ordinary DSH turn to finish when its Session is adopted, so that adoption does not discard a response already in progress.
15. As a user, I want new input to the adopted conversation held until that in-flight turn settles, so that two independent writers do not race in one Session.
16. As a user, I want held input processed later through Main with the current configuration, so that adoption immediately establishes product ownership without changing the outcome of the old turn.
17. As a user, I want message bodies and ordering read from DSH Session events, so that one system owns the conversation transcript.
18. As a user, I want work status, Router association, input receipts and authorization facts to remain durable in the Engine, so that native transcript reuse does not remove product behavior.
19. As a user, I want an actionable error when native Session creation or an authorized work directory is unavailable, so that I know what condition prevents a new Main.
20. As a user, I want the product to refuse Main creation when DSH cannot provide a native Session, so that the product does not silently create another history path.
21. As a user, I want a migration or startup failure to leave the original DSH Session and its transcript intact, so that recovery does not lose the only source history.
22. As a user, I want multiple adopted and newly created Main conversations to remain isolated from one another, so that messages, Router state, sequence numbers and work links do not cross between conversations.
23. As a remote connected client, I want the existing product authorization rules to remain in force, so that native Session access does not expand remote list, create or write permissions.
24. As a maintainer, I want the DSH Session API to remain the public integration seam, so that this feature does not patch DSH or depend on private installation files.
25. As a maintainer, I want an isolated product-profile test to exercise the complete creation and adoption behavior with temporary data and a mock model, so that the behavior is verified without touching a user's DSH home or using real credentials.
26. As a maintainer, I want Engine and Session Reader tests to assert the public behavior at authorization, adoption, routing and recovery boundaries, so that failures identify which contract broke.

## Implementation Decisions

- DSH's documented Session controller and existing DSH client surface are the only native Session integration. Do not patch DSH, add an alternate renderer or depend on private DSH installation files.
- DSH Session identity is the identity for a physical transcript. SuperAgent maintains a stable logical Main identity and maps it to the current physical Main Session, its rollover generations and its Router/work state.
- Native Session creation in the product profile is an Engine-owned Main creation operation. A native create request must establish Main and Router state before the resulting Session becomes available for input.
- Existing ordinary Sessions are adopted in place. Adoption is restricted to the isolated DS SuperAgent DSH profile, the current authorized canonical work directory and Sessions not identified as product-internal or child execution Sessions. Unknown or ambiguous ownership is excluded from the user list.
- Session discovery and filtering must use documented DSH Session metadata and product-owned durable associations. It must fail closed when ownership, parentage or directory eligibility cannot be established.
- Keep `~/.dsh` outside product migration, reads and writes. Tests use a throwaway DSH home and temporary storage.
- The existing Classic Agent native create path becomes a Main creation path. Product-created Sessions do not remain independent Classic chats.
- The existing Main conversation creation action and native DSH creation action converge on the same Engine operation. Session selection resolves to a logical Main rather than directly granting a second write path.
- All new Main input enters through the authenticated product command and Engine pipeline, then uses the public DSH Agent loop. Native DSH Session prompt/control APIs must not create an untracked write path for Main.
- DSH Session events are authoritative for transcript bodies and ordering. Do not persist a second copy of user and assistant message bodies as Main transcript records. The Engine continues to persist product state such as logical Main identity, current Session mapping, Router identity, command identity and status, work association, authorization facts, recovery state and attachment references.
- On adoption with a running Session turn, persist the Main association immediately and establish a per-conversation input barrier. Let the already running turn settle under its existing execution. New input remains durable and queued until that turn ends, then runs through Main using the current Main model and instructions.
- Rollover updates the physical Main Session mapping while preserving the logical Main and its list entry. Old generations remain available as transcript history through the logical Main, but are not separate user-facing conversations.
- Router, Worker and other internal Sessions remain outside the user-facing native list and cannot be opened as writable user conversations. Existing read-only execution observer surfaces remain governed by their current scopes.
- If native Session persistence or the current authorized work directory is unavailable, Main creation fails with an actionable unavailable state. Do not fall back to a product-history-only conversation.
- This specification changes the previously recorded Classic Agent and Main navigation design boundaries. The product profile must preserve authorization and DSH Session isolation while allowing the explicitly filtered Main Session list and Engine-owned create operation.
- The endpoint allowlist omission affecting the current SuperAgent `+` action is addressed as part of converging that action onto the same creation contract. Unsupported endpoint requests remain rejected.

## Testing Decisions

- The highest acceptance seam is the isolated DS SuperAgent product-profile probe using the real profile assembly, documented DSH Session APIs, temporary `DSH_HOME`, temporary product storage, an authorized temporary work directory and a mock LLM.
- The profile-level test must verify that both native DSH creation and the existing SuperAgent creation action resolve to Main, Main receives a stable product association, and user input goes through the Main pipeline and Router behavior.
- The profile-level test must seed existing eligible and ineligible Sessions in the throwaway profile. It verifies in-place adoption and preserved Session IDs/history for the exact authorized directory, excludes another directory and internal Router/Worker Sessions, and never touches the real user DSH home.
- The profile-level test must exercise adoption during an in-flight DSH turn, confirm the old turn can finish, confirm new input is held until settlement and then processed through Main, and confirm the newly selected Main configuration applies to subsequent input.
- The profile-level test must cause Main context rollover and verify the native list still exposes one logical Main entry while history spans the old and current Session generations.
- The profile-level test must verify native Session unavailability and missing authorized work directory prevent creation with a user-visible unavailable state and no product-history fallback.
- Targeted Engine tests verify stable logical identity, Session association, Router/work scoping, event-backed transcript projection, rollover mapping, durable queued input, migration idempotency and restart recovery through public commands and queries.
- Targeted Session Reader tests verify owner authorization, filtering of ordinary lists and control projections, rejection of internal or out-of-scope Session access, Main prompt/write routing and the Classic-to-Main creation transition.
- Client API tests verify both creation entry points call the same supported product contract, the former `+` endpoint is no longer rejected locally and unsupported endpoints still fail before reaching the Host.
- Good tests observe externally visible results through the product Host, DSH Session surface and persisted event behavior. They must not assert private maps or internal call ordering when the behavior can be checked through public outcomes.
- Existing prior art includes the isolated profile probe, product API tests, Main Session Reader authorization tests, Main conversation Engine tests, Main rollover tests and Classic Agent surface tests.
- All checks use the mock model, temporary data, a disposable DSH profile and isolated working directories. Never target the user's `~/.dsh`, installed application data or a DSH instance the user runs.

## Out of Scope

- Importing, reading, modifying or migrating Sessions from the user's personal `~/.dsh`.
- Exposing Router, Worker, child Agent or other internal Sessions as ordinary writable conversations.
- Preserving an independent Classic Agent conversation mode for product-created Sessions.
- Copying DSH transcript bodies into a second SuperAgent Main transcript store.
- A new renderer, a replacement DSH interface, a parallel conversation list or a new DSH fork/patch.
- Changing Router/Worker execution observer capabilities beyond keeping their existing read-only scope and hiding their Sessions from the native user list.
- Changing external source history, Ticket/Assignment lifecycle, delivery semantics or the user's authorized work-directory policy.
- Deleting or rewriting an original Session when adoption fails.

## Further Notes

- Product direction decisions for this specification were confirmed in the conversation: use DSH native sessions for all product creation and navigation; automatically migrate prior product-profile user Sessions; preserve Session IDs and history; migrate only the current authorized working directory; hide Router/Worker Sessions; immediately associate an adopted Session while allowing an in-flight turn to finish; use current Main configuration for subsequent input; treat DSH events as the transcript authority; and block creation rather than fall back when native Session prerequisites are unavailable.
- The approved test seam is an end-to-end isolated DSH product Profile with temporary data and a mock model, backed by targeted Engine, Session Reader and client API tests.
- The current user-visible failure is explained by the client API allowlist omitting the Main conversation list/create endpoints. The new contract must make both existing and native creation routes converge on the Engine operation.
- The repository is currently on `dev`. This specification does not implement the feature or alter the product runtime.
