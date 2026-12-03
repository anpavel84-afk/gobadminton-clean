# Native UI behavior contract · H-01 / V-01 / V-02 / V-03

Bounded #522 record. Authority order: Owner decision → `SITEWIDE_UI_STYLE_GUIDE.md` → `VENUE_GALLERY.md` → accepted web `VenuePopup` / `VenueGallery` / `RootNav` → native adapters. Route inventory is source-presence evidence, not finished-screen acceptance.

Status labels: **VERIFIED_SOURCE** (inspected code/docs), **GAP** (confirmed missing/different native behavior before this repair), **UNVERIFIED_DEVICE** (no emulator/device proof in this source step).

## H-01 · Shared header actions

| Field | Content |
| --- | --- |
| Authority | Web `RootNav.tsx` topbar actions + `foundation.css` mobile `gap: 8`; native `ui.tsx` Header + `theme.ts` `interaction` 48×48 |
| Entry | Ordinary screens with brand left; Radar then profile in one trailing group |
| Trigger | Layout only; Radar/profile keep independent press targets and existing callbacks |
| Expected | Fixed 8 logical-unit gap inside the trailing group; remaining width between brand and group; profile omitted on `/profile`; light/story custom `action` still works; Radar open does not auto-enable/publish |
| Accessibility | Named individual controls; no group-level accessible wrapper that hides children |
| Evidence | Scenario H1; screenshot `01-header` |
| Status | **VERIFIED_SOURCE** web grouped actions; native Header now groups Radar→profile (**was GAP** space-between across separate children); **UNVERIFIED_DEVICE** painted-circle spacing / large-font clip |

## V-01 · Venue sheet state and ownership

| Field | Content |
| --- | --- |
| Authority | Owner map-popup decision; web `VenuePopup.tsx` compact/handle thresholds; native `maps.ts` Back/close hierarchy |
| Entry | Games/Players map venue selection (no venue-route navigation merely to expand) |
| States | none → compact → expanded; expanded info/schedule; selected media owned above branches |
| Gestures | Compact UP expands with live height growth toward measured/available expanded (web VenuePopup); compact DOWN dismisses; expanded HANDLE DOWN collapses via translateY; expanded BODY keeps ScrollView. Axis lock 8dp; compact origin is touch-down even after delayed grant; dy≤−56 / dy≥64 with terminal release sample; handle half measured/available travel or ≥0.5 dp/ms (same native event clock; stale >100ms ignored). Handle panHandlers live on a host `View` (not `Pressable` — RN Pressability overrides responder callbacks); ordinary tap/a11y activate remain on the Pressable child. Follow-on tap suppress is gesture-local; control origins retire on press-out/cancel; gallery second finger irrevocably retires until new grant; retired generation ignores late release |
| Close hierarchy | Filter Back → expanded collapse → compact deselect → map exit; X expanded collapses, compact closes |
| Layout | One expanded body scroll; sticky Create only expanded verified venue; compact has no Create; safe bottom reserved once; compact overflow ScrollView without a new gallery strip below the settled row |
| Accessibility | Named expand/collapse/close; expanded state exposed; local Modal + obscured-background isolation when expanded; escape/Back; focus to handle on expand, compact control on collapse, and host `returnFocusRef` opener/fallback on final dismiss via `createReturnFocusLifecycle` (intentional dismiss restore survives sheet unmount; obsolete nav/scope cancels) |
| Evidence | Scenarios V1–V6 |
| Status | **VERIFIED_SOURCE** close/measurement owners; native responders + local Modal lifecycle (**was GAP** tap-only / entry-only focus); **UNVERIFIED_DEVICE** real touch/scroll/safe-area/TalkBack/keyboard |

## V-02 · Venue gallery axis and continuity

| Field | Content |
| --- | --- |
| Authority | `VENUE_GALLERY.md`; web `VenueGallery.tsx` axis lock 10 / commit 48 |
| Trigger | Horizontal swipe on gallery/compact image; expanded explicit previous/next ≥44dp + counter; compact accessible paging on the established image region (no extra strip below settled compact row) |
| Expected | Left→next / right→previous modulo wrap; zero/one image no pretend paging; horizontal never expands sheet or opens credits; vertical compact image yields sheet; expanded image vertical keeps body scroll; load/error/retry scoped to selected media identity |
| Continuity | Selected media survives compact↔expanded and info↔schedule; refresh keeps surviving URL/id; removed falls back to main/first; new venue/city does not inherit |
| Evidence | Scenario V7 |
| Status | **VERIFIED_SOURCE** web gallery; native controlled selection + swipe + media-identity errors (**was GAP** button-only local index); **UNVERIFIED_DEVICE** axis arbitration on device |

## V-03 · Venue ratings and comments (expanded only)

| Field | Content |
| --- | --- |
| Authority | Accepted web StyleGuide + existing native primitives; API venue-community public targets; Owner #522 / OD-017 carryforward |
| Entry | Expanded verified venue only — after contacts and schedule; compact preview has **no** UGC and keeps the current compact shape |
| Surfaces | Inline community rating summary/own vote + public comments/replies; report subject/reason/detail freeze; anonymous guest read; native bearer closed to venue-community public targets before lookup (never global private player/game enable) |
| Writes | Exact explicit review → commit; UNKNOWN retain frozen human context across venue switch/back and pagination omission; retry exact packet only; no GET-inferred success; refresh never sends or settles a write |
| Authority retirement | Explicit logout or actor/session/generation change removes private frozen text/report/context from root history; late ACK/error must not reinsert retired operations or repaint/reload for a new actor; same-id reentry does not resurrect retired context; no auto replay |
| Edits | Compatible collapse/schedule/cancel/reopen retains edit drafts; authoritative revision/deletion/private/permission or actor retirement clears incompatible edits; successful masked edit clears only its matching draft (photos preserved via existing photoIds) |
| Non-scope | Photos authoring and verified postgame reviews remain separate unfinished scope; no generic ShareExperience CTA; cookie/guest/CSRF/server moderation rights unchanged |
| Evidence | Scenarios V8–V10; mobile unit `venue-community` / auth community ports |
| Status | **VERIFIED_SOURCE** coordinator + expanded host seam + native venue principal opt-in; **UNVERIFIED_DEVICE** Owner UI / Xiaomi; code12 is TARGET SOURCE ONLY until genuine gates/build/delivery |

## P-01 · Own profile level / район-метро / О себе

| Field | Content |
| --- | --- |
| Authority | Accepted web `ProfilePage.tsx` editor fields + `LevelGuide` / `lib/level-guide.ts` identities; native `profile.ts` / `ProfileEditor` / existing Label·chip·sheet·keyboard patterns |
| Entry | Authenticated `/profile` existing «Игровой профиль» editor (name/city already present) |
| Trigger | Explicit level choice (Keep / Не знаю / pilot / ntrp half-step), район/метро ≤64, О себе ≤500; one Save / Cancel |
| Expected | Unknown scale/version preserved until explicit change; wire omits unchanged level/area/bio; explicit null clears; saving these fields does not mutate visibility/contact/consent/trainer/looking; frozen packet + exact retry; actor/session retirement unchanged |
| Accessibility | Labelled controls; multiline bio; level sheet uses existing DiscoverySheet focus return |
| Evidence | Scenario P1; mobile unit `profile.test.ts` |
| Status | **SOURCE_ONLY** implementation/source for this slice pending actual owning review, independent QA, and device gates; parse/selftest is not independent QA or device PASS; **UNVERIFIED_DEVICE** no current device/emulator PASS; photos/privacy/linked identity remain unfinished; contactPolicy see P-03 |

## P-02 · Own profile avatar change/remove

| Field | Content |
| --- | --- |
| Authority | Accepted web `ProfilePage.tsx` + `AvatarEditor.tsx` composition; native `profile-avatar.ts` / `profile-avatar-runtime.ts` / existing `ProfileEditor` |
| Entry | Authenticated `/profile` existing «Игровой профиль» editor — Change/Delete precede text fields |
| Trigger | OS photo-library still image (no camera/mic); Cancel; Delete when uploadedUrl present; explicit retry/refresh only |
| Expected | Approved uploadedUrl or initials only (`providerUrl:null`); on-device 512 derivative ≤512KiB; text draft preserved across photo ops; duplicate taps one dispatch; ambiguous write reconciles via GET `/me/social-profile` |
| Accessibility | Labelled photo controls; busy status while saving |
| Evidence | Scenario P2; mobile unit `profile-avatar.test.ts`; API `native-avatar.foundation.test.ts` (DB harness) |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — ADDRESS1 source repair against Astra/Root findings; genuine lock/native modules/binary/device remain Root/QA; iOS original-container fallback and native white-flatten are bounded blockers, not parity claims; not VERIFIED_SOURCE |

## R-01 · Discovery card public role history (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `DiscoveryGameCard` + `RoleReputationCardActions` / `RoleReputationPanel` / `RoleReviewsDialog` read path; backend `RoleReputationController` PUBLIC GET; Style Guide; no new design concept |
| Entry | Native `GameCard` people band — TRAINER → ORGANIZER → «Отзывы и история» → details/share (ordinary: organizer actions stay on host row; trainer-led actions after disclosure) |
| Trigger | Explicit expand only; no eager per-card fetch, polling, or synthetic counts |
| Expected | Lazy `GET /games/:gameId/role-reputations/:role` then cursor `GET /role-reputations/:handle?gameId`; separate organization/training lanes; confirmed-history label never invents 0 from null; published review text + public reply; `basis_under_review` keeps text with «Основание на проверке»; empty/unavailable/loading/error+retry; pagination append/dedupe with game/role/handle provenance; late callbacks retired on collapse/game switch |
| Non-scope | Auth-bound authoring/replies/reports/private context; cancellation/capacity; Bearer broadening; profile identity projection; PROD |
| Evidence | Mobile unit `role-reputation.test.ts`; source APK counter 22 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL; not VERIFIED_SOURCE / not device PASS |

## R-06 · Native PUBLIC role-review author loop (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `RoleReviewComposer` / `RoleReviewsHistory` / `RoleReputationPanel` author entry + Astra native MyGames «Отзывы» placement; existing `/me/role-reviews*` service/DTO; Root address3 single AuthProvider host seam |
| Entry | Game role card «Поделиться опытом» (guest → existing auth return `/games/:id` + bounded pending role/game); MyGames «Отзывы» → «Мои публичные отзывы о ролях»; receipt link to same own-history sheet |
| Trigger | Explicit public audience + unchecked consent; consent-preview then create; withdraw at current version only |
| Expected | Exactly one `PublicRoleReviewHost` under RootLayout `AuthProvider` (not per-card / not PostgameSurface); guest author admits closed local goal into SecureStore pending + verified-session unclaimed (role/handle/game only); host `claimPublicRoleGoal` (sync at-most-once + post-clear deadline recheck) restores bare origin, waits for actual pathname match, then `openResumedPublicComposer` after credential-omit public game/role projection + exact eligibility with frozen original game (no silent fallback basis; later basis loss → unavailable); claim-phase path+navGen captured before SecureStore await so intervening unrelated navigation (incl. ABA / already-at-goal leave→return) drops without old-origin `replace` even when path again equals goal, while unchanged claim-start and own single expected goal-path commit still restore; unmatched pending resume retires on intervening unrelated pathname (`waitFromPath`) so later ordinary origin visit cannot reopen a consumed goal; eventual-open `isLive` requires current pathname === pending origin sync (not only after passive cleanup); host lifetime/`isLive` + surface/eligibility gen fence navigate-away and reader/history replacement; warm `resumePendingPublicAuthor` remains secondary; cancel fences in-flight exchange; warm/cold expiry durably retires pending/goal and cold cleanup write failure fail-closes storage; server eligibility `may_submit` bases; PENDING receipt ≠ publication; own list ≤50; consent reset on text/topics/audience/game/role/subject/session; multiline LF public text; original-key UNKNOWN replay; private CommandReview never opens for public packets; same `PostgameCoordinator` mutation owner; per-review withdraw version/status fences; late create receipt owned by surface/editor generation; shared focus remember/clear for catalog+MyGames; Russian actionable notices (no raw server CODE) |
| Unfinished | Physical device / iOS / OTA / VoiceOver clearance unverified; process death between durable claim and visible UI may require reselect (at-most-once); remaining #522 surfaces outside this cold-goal slice |
| Non-scope | Private→public promotion; score/public skill; new backend design; PROD |
| Evidence | Mobile unit `auth.test.ts` six cold-goal families + QA1/QA2 concurrent/cancel/deadline/expiry/storage-fail regressions; `entry.test.ts` player-detail cold return; `public-role-reviews.test.ts` resumed origin/lifetime/frozen-basis + QA3 host navigation seams + address4 already-at-goal ABA + root-host wiring; source APK counter 36 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 public author cold-goal source slice + QA1 address1 + QA2 address2 + QA3 address3 host navigation + address4 claim ABA; not VERIFIED_SOURCE / not device PASS / not product acceptance |


## R-08 · Native PUBLIC role recipient reply/report (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `RoleReviewsDialog` + Astra High #522 parity; `GET /role-reputations/:handle`, `POST .../reply-commands`, `POST .../reports`; Root `PublicRoleReviewHost` + same `PostgameCoordinator` journal |
| Entry | Game/profile role lane «Ответить или пожаловаться» (guest → closed local reader goal + bare `/games/:id` or `/players/:publicPlayerId` auth return; signed-in opens root reader sheet); profile binds `publicPlayerId` (no invented gameId); reserved `/players/browse` not a detail; cold `hydratedEntryRoute` restores player-detail |
| Trigger | Explicit reply consent + preview/submit; explicit report reason/submit; cancel sends nothing while idle; in-flight report Cancel disabled/guarded (shell Close + UNKNOWN reconcile remain) |
| Expected | Typed `canReply`/`canReport`/`subjectOwnReply` from current actor page only (actions on root reader sheet, not disclosure rows); guest cold goal claimed once after verified session; host restores bare origin, waits for actual pathname match, then `openResumedPublicReader` after credential-omit public game/profile role→handle binding plus current typed by-handle projection (denial/replaced origin/mismatch/missing origin port suppresses sheet); same QA3/address4 claim-phase navGen (incl. already-at-goal ABA) / unmatched `waitFromPath` retire / eventual `isLive` pathname fences as R-06; host lifetime/`isLive` + surface gen fence navigate-away; cancel/expiry/replacement login drop stale goals (no warm inheritance; cancel fences post-consume exchange); consent retires on newer typed review/reply versions without silent rebase; **root-read authority loss** (network/mismatch/unavailable) retires reply consent/hash + in-flight preview while preserving draft text (append transient keeps prior rows/consent/same cursor); retry after non-authoritative read requires fresh consent before preview/send; append merges duplicate handles with version/permission fences; transient append failure keeps prior rows + same nextCursor retry (loadingMore/moreError ≠ root error); auth/visibility denial retires rows/forms; selected report form under its row with same-row draft preserve + a11y focus/scroll reveal via optional `Page.scrollRef`; open report editor retires when live row loses `canReport` or changes published revision (form gated on current permission; already-dispatched UNKNOWN packet independent; auto-retire focus → visible row/reader heading); reply/report ACK paint scoped to owned handle (no whole-thread freeze) with **separate UI receipt gates** (successful reply must not disable report and vice versa; active/UNKNOWN journal still serializes); reply receipt bound to original packet `expectedReviewRevision` for paint+retire across ACK/GET orderings (unchanged aggregate + newer published revision retires; stale ACK must not paint or erase new-revision draft/consent; fresh consent+preview+explicit Send required); **report receipt bound to original packet `expectedRevision`** for paint+retire (same-revision dedupe; N→N+1 retires so canReport N+1 may open; deferred old ACK after newer GET must not paint or erase new-revision report draft); **deferred business rejection** settles original journal only — notice/hash/preview/follow-up GET require original dispatch surface gen + role + full game/profile origin (A→B must not refresh/mutate other reader); **hard authorization denial** on reply/report (port private or 401/403/404) keeps immutable UNKNOWN original packet and retires only the owning reader private projection/editor/consent/hash/painted ACKs (late pending GET cannot resurrect; A→B delayed denial must not clear B; fresh typed read + renewed consent required, no autosend); matching reply consent-preview hard denial retires the same write authority; **UNKNOWN same-actor null quarantine** preserves original dispatch bind/origin (replacement/close-reopen cannot inherit ACK authority; still-open original may rebind session/gen; packet immutable; explicit reconcile only); deferred older ACK cannot paint over newer typed aggregate; Russian `subjectOwnReplyLabel` without raw status codes; OpenAPI Origin/CSRF cookie-conditional on reply/report; guest projection private-field-free |
| Unfinished | Physical device / iOS / OTA / VoiceOver/TalkBack/hardware-keyboard clearance unverified; process death between durable claim and visible UI may require reselect; remaining #522 surfaces outside this cold-goal slice |
| Non-scope | Reply-withdraw UI; report-on-reply UI; PROD; OTA; C5 |
| Evidence | Mobile unit `auth.test.ts` cold-goal families + QA1/QA2 regressions; `entry.test.ts` player-detail; `public-role-reviews.test.ts` QA3 host navigation seams + address4 already-at-goal ABA / `role-reputation.test.ts`; API disposable native bearer reply/report + profile-origin; source APK counter 36 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 public reply/report cold-goal + QA1 address1 + QA2 address2 + QA3 address3 host navigation + address4 claim ABA fences retained; not VERIFIED_SOURCE / not device PASS / not product acceptance / not built |

## S-01 · Swipe bounded next-card media warmup (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `PlayerBrowseMedia.browseMediaNeighborhood` / `PlayerBrowseDeck` prepare window; native `player-browse-media.ts` + `player-browse.tsx`; existing `playerMediaUrl` + RN `Image.prefetch` |
| Entry | «Свайп» browse episode with already-loaded eligible peers |
| Trigger | Selected card / episode / actor / filter / focus / foreground changes |
| Expected | Warm cover+avatar for current + up to 4 ahead (+ previous); strict cap/dedupe by publicPlayerId+mediaKey; current priority; abort/retire on filter/logout/actor/blur/background/close; never block swipe or match commands; never commit previous peer image into the visible card; only DTO-authorized media (no speculative profile GET); load/error/fallback remain honest |
| Non-scope | Gesture/match redesign; new cache framework/dependency; revocation guarantees beyond platform image cache; latency claims without measured readiness; PROD |
| Evidence | Mobile unit `player-browse-media.test.ts` / `players-swipe-inline` / `player-browse`; source APK counter 23 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 media-warmup source slice; not VERIFIED_SOURCE / not device PASS / no latency claim |

## P-03 · Own profile personal-message permission / contactPolicy (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `ProfilePage.tsx` «Разрешать личные сообщения» + `PATCH /v1/me/social-profile` `{expectedVersion,contactPolicy}`; native `profile.ts` / `own-profile.tsx` Switch; existing bearer own-profile port |
| Entry | Authenticated `/profile` own-profile card — «Личные сообщения» section (settings composition) |
| Trigger | Explicit Switch only; checked iff authoritative `contactPolicy === 'requests'`; disabled while version&lt;1, command/peer busy, or not ready |
| Expected | Policy-only wire; serialize with name/avatar/cover; receipt confirms server policy+version; dirty name/level/area/bio draft preserved; closed blocks new incoming / history retained; no catalog visibility, trainer, looking, Radar, consent, or identity side effects; UNKNOWN exact-packet retry; late ACK cannot repaint new actor; version0 not faked |
| Accessibility | Named Switch + helper; busy/unknown pending copy; large-text row layout |
| Non-scope | Directory visibility PUT (separate P-06); trainer/looking activation; first-message admission policy; new consent defaults; PROD |
| Evidence | Mobile unit `contact-policy.test.ts` / profile·auth; optional API `native-players.foundation` bearer policy case; source APK counter 24 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 contactPolicy native parity source; not VERIFIED_SOURCE / not device PASS |

## P-06 · Own profile catalog visibility / directoryVisible (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `ProfilePage.tsx` «Показывать профиль в каталоге» + `PUT /v1/me/social-profile/visibility`; native `profile.ts` / `own-profile.tsx` Switch; Owner #448 city not prerequisite; consent only when ON+stored |
| Entry | Authenticated `/profile` own-profile card — «Видимость профиля» after «Ищу игру», before «Личные сообщения» |
| Trigger | Explicit Switch only; checked iff authoritative `directoryVisible`; disabled while version&lt;1, command/peer busy, or not ready; no autowrite on mount/login/reauth/foreground/refresh |
| Expected | Visibility-only PUT wire `{directoryVisible,expectedVersion,consentPolicyVersion?}`; never via profileWireBody/PATCH; serialize with text/contactPolicy/Looking/avatar/cover/trainer peers; OFF retains Radar consent and leaves contact/Looking/trainer untouched; UNKNOWN exact-packet retry; 409/consent-invalid → rebase refresh; success copy from adopted DTO |
| Accessibility | Named Switch + five preview rows (Показывается/Скрыто); busy/unknown pending copy with intent-named retry; no city-required helper |
| Non-scope | New coordinator/framework; fabricated consent; PROD; store permissions |
| Evidence | Mobile unit `visibility.test.ts` / own-profile·profile·contact·looking; API `native-players.foundation` bearer visibility case; source APK counter 29 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 catalog visibility native parity source; not VERIFIED_SOURCE / not device PASS |

## R-11 · Native DM peer game invitation chooser + explicit create (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `DirectConversation` + `InvitationChooser` + `invitation-continuation` eligibility; existing native Messages DM + invitation detail; `POST /games/:gameId/invitations` requirePrincipalMutation + OpenAPI NativeBearer on create (outgoing list GET remains cookie-only; revoke opted in R-12) |
| Entry | Authenticated loaded `/messages/direct/[id]` with ready readable pending (sender or recipient) or accepted DM; explicit «Пригласить на игру» for current conversation peer only |
| Trigger | Manual chooser open via render-captured `mayOpenDmInvitationChooser` (actor/session + viewGeneration + foregroundLifecycle) revalidated on press with live `isPeerSafetyHeld` / message-pending / invitationAuthoring busy; managed-games load/retry with cursor/dedup/fence; explicit send after fresh game GET; UNKNOWN exact-packet retry; cancel returns same DM/draft |
| Expected | Russian web copy; invitation chooser independent of DM acceptance (pending both roles + accepted); ordinary send stays accepted-only; opening chooser never accepts DM / creates participation / reserves a seat / auto-sends; eligibility at action time (published/future start/open deadline); blocked/safety-held peer cannot open/send; blur/refocus/background/actor/thread change retire captured callback (no fresh permit at press); load/error/busy refuse; actor/session/surface fences; stale 409 refreshes list without auto-resend; success opens existing invitation detail only while surface remains intended; clear on logout/account switch; existing fresh-game/idempotency/UNKNOWN/receipt preserved |
| Accessibility | Sheet title/hint; busy/UNKNOWN announced; return-focus to invite control; large-text/safe-area retained |
| Non-scope | Discovery/manager outgoing-list/recommendations; preferredGameId create-resume; PROD; versionCode bump (release agent owns 68); device/OTA/iOS completion (directory first-contact is R-11b) |
| Evidence | Mobile unit `invitation-authoring.test.ts` / `auth.test.ts`; API `native-messages.foundation` create NativeBearer case (bearer create without accepted DM); source APK counter 45 + NATIVE68 pending-DM follow-on |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native DM invite create + NATIVE68 pending-DM chooser; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-11b · Native directory first-contact game invitation before first message (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `NewContact` «Пригласить на игру» + existing native `InvitationChooser` / `InvitationAuthoringCoordinator` root owner; `ContactCoordinator.mayInviteFromDirectory`; same `POST /games/:gameId/invitations` body `{inviteePublicPlayerId,expectedGameVersion}` |
| Entry | Authenticated ordinary-directory `/messages/new/[publicPlayerId]` with contact.state=none, canRequestContact, no first-message command, no safety hold — not Radar ready/staged |
| Trigger | Explicit chooser open (no auto message/invite); managed list + fresh game GET + explicit send; Cancel returns to composer keeping draft; UNKNOWN exact retry from first-contact screen after chooser close |
| Expected | Distinct `new-contact` origin (no fake conversationId); origin/view/actor/safety rechecked after fresh GET and post-token; blur/background/target-actor change/first-message/retire ABA → zero new POST; first-contact cleanup/AppState release only the captured new-contact origin lease (`closeOwnedOrigin`) so a blurred Stack host cannot close a newer DM/other-target surface; AppState + lease capture are focus-owned (unfocused Stack host must not openComposer/overwrite lease); outside-chooser checking/sending progress is route-scoped to live origin peer (checking) or immutable packet peer/actor (sending) so peer A operation never paints on peer B; actor/peer-scoped UNKNOWN notice+exact retry remain visible while directory refresh is loading (retry needs no new-send/directory-read authority); late ACK does not navigate foreign/reopened surface; existing DM direct origin unchanged |
| Accessibility | Same sheet copy/tokens as R-11; return-focus to invite control; busy/UNKNOWN outside chooser announced (including during directory loading, own route only) |
| Non-scope | Radar invitation UX; discoveryProof on invite wire; API/versionCode/counter59 change; PROD; device/OTA/iOS |
| Evidence | Mobile unit `invitation-authoring.test.ts` / `contact.test.ts` / `auth.test.ts`; reuse accepted API create NativeBearer evidence |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL directory first-contact invite source; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED / not READY/ACTIVE |

## R-12 · Native invitation detail manager revoke + Open game (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `InvitationDetail` manager revoke + Open game; current `GET /me/games` managed projection (never inviter/createdByMe); `POST /invitations/:id/revoke` requirePrincipalMutation + OpenAPI NativeBearer; organizer list GET remains cookie-only; service/idempotency/current-manager/version unchanged |
| Entry | Authenticated Messages invitation detail (and shared `InvitationDecisionBody`) when viewer is not invitee |
| Trigger | Detail load paginates managed games (fail-closed); explicit «Отозвать приглашение» only when `managerEligible`; UNKNOWN exact-packet manual retry; «Открыть игру» via native `/games/:id` for manager or accepted+participation recipient |
| Expected | Role-appropriate pending copy («Ожидает ответа» manager / «Вас приглашают в игру» recipient); recipient accept/decline preserved; latest invitation version; actor/surface/session fences; rights loss clears revoke without POST; no auto after login/refresh/restart |
| Accessibility | Existing Russian controls/tokens; busy/UNKNOWN announced; large-text/safe-area retained |
| Non-scope | Organizer outgoing invitation list UI; new discovery/recommendation APIs; business-rule copies; PROD; device/OTA/iOS completion |
| Evidence | Mobile unit `messages.test.ts` / `invitation-authoring` wiring; API `native-messages.foundation` revoke NativeBearer case; source APK counter 46 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native manager revoke + Open game; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-13 · Native invitation Open game via readable matching game (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `InvitationDetail` lines 28/57: `getGame` then «Открыть игру» whenever game is readable, independent of invitation status / manager; native `ParticipationCoordinator` public game read + authenticated fallback only on real public 404 |
| Entry | Authenticated Messages invitation detail and inline MyGames invitation panel (`InvitationDecisionBody`) |
| Trigger | Focus/foreground/version-fenced fresh `loadGame(invitation.gameId)`; explicit «Открыть игру» only when matching game id settled ready; navigation return re-reads; press bound to rendered actor/view |
| Expected | Pending recipient and terminal statuses can open when game readable; loading/error hide only the link; accept/decline/revoke and `managerEligible` unchanged; no rights expansion from manager/acceptanceContext/gameId alone; A→B→A / blur / session fences; UNKNOWN exact packet retained; Games `[id]` loading/errors/Back unchanged |
| Accessibility | Existing Russian «Открыть игру» TextButton / tokens; large-text/safe-area retained |
| Non-scope | Backend/contracts/deps; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Mobile unit `invitation-game-navigation.test.ts` + Messages/MyGames wiring; source APK counter 47 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native Open game readable-game parity; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-14 · Native court arrangement status read + manager update (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameCourtBooking` / GameDetail + OwnedGameSummary; GET/PUT `/games/:gameId/court-booking` requirePrincipal / requirePrincipalMutation + OpenAPI NativeBearer; court-record CAS version; four organizer-declared statuses; disclaimer «Со слов организатора. Приложение не проверяет бронь.» |
| Entry | Authenticated `/games/[id]` after confirmed or managed eligibility; managed summary when membership already resolved |
| Trigger | Explicit panel load after eligibility; manager save with frozen Idempotency-Key + expectedVersion; manual UNKNOWN exact retry; focus/foreground/actor fences; no auto-write after login |
| Expected | Manager edit vs participant readonly via `allowedActions.canUpdate`; denied/failed eligibility skips private GET; stale 409 requires authoritative reread; route/actor change retains unresolved UNKNOWN without repainting another game; cookie Origin/CSRF preserved for browser path |
| Accessibility | Existing Russian labels + DiscoveryChip / PrimaryButton tokens; large-text/safe-area retained |
| Non-scope | Booking provider/payments/capacity/participation policy; deps/migrations; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Mobile unit `game-court-booking.test.ts` + `auth.test.ts`; API unit mock rename + `native-game-management.foundation` native court case; source APK counter 48 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native court arrangement; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-15 · Native private game venue contacts (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameVenueContacts` / GameDetailPage; existing authenticated GET `/games/:id` (no new endpoint); server emits `contactPhone` / `contactWebsite` / `bookingNote` only for active owner/manager or confirmed participation; public omission authoritative |
| Entry | Authenticated `/games/[id]` for current actor + validated displayed game/venue; issues its own bearer detail read even when public game read already succeeded |
| Trigger | Focus lease load; foreground return refreshes; blur/unmount/logout/actor/session/game/venue change clears in-memory private projection; rendered link handlers carry actor/game/venue/focus/read/foreground + exact validated action |
| Expected | Separate private projection never merges into `parseAuthenticatedGame` / publicApi / participation.games / managed lists / venue catalog; safe tel: and original-authority HTTP(S) only; booking note plain text ≤500; successful empty omits section; loading/error never advertise old private values; retired callbacks open zero URLs |
| Accessibility | Labels «Контакты площадки» / «Телефон» / «Сайт» / «Информация о бронировании»; existing TextButton/Label tokens; open-failure copy from venue public links |
| Non-scope | New API/deps/business policy; persistent private cache; frontend rights inference; device/OTA/iOS/full parity; PROD; Mode B READY claim |
| Evidence | Mobile unit `private-game-venue-contacts.test.ts` + `auth.test.ts` + participation strip assertion; API `native-participation.foundation` bounded contacts case; source APK counter 49 |
| Status | **DEV_ACCEPTED_SOURCE** — Source49 DEV ACCEPTED (`r45422919035-a1`, SHA `554eaf0143d419c2f305b985e10c9a45ded1a83d`); device/OTA/iOS/full parity NOT_COMPLETE; UAT=NOT_TESTED; #522 PARTIAL |

## R-16 · Native game-detail compact public venue community summary (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameVenueContacts` compact rating section / GameDetailPage signed-in mount; existing public `GET /venue-community-summaries?venueIds=` via `publicApi.communitySummary` (credentials omit) + `parseSummaries`; native community presentation copy from `venue-community.tsx` |
| Entry | Authenticated `/games/[id]` sibling of private contacts; venue-keyed `useResource` / LatestResource only — no community owner / private coordinator |
| Trigger | Mount load for displayed venue; venue change retires prior key; AbortSignal cancellation; explicit retry after transport error |
| Expected | Honest loading / error+retry / unavailable / empty / available average·count (no fabricated scores); remains visible when private contacts empty/denied; stale venue A must not paint under B; CTA «Оценки и обсуждение» → `/venues/[id]` with `from=game` return (no native `#ratings` scroll claim); never mounts `NativeVenueCommunity` or private vote/comment/photo actions |
| Accessibility | Label «Оценки площадки»; header «Оценки сообщества»; existing Label/TextButton tokens; average a11y includes count |
| Non-scope | Full community owner; private votes/comments/photos; backend/deps; device/OTA/iOS/full parity completion; PROD; Mode B READY claim; APK49 publication |
| Evidence | Mobile unit `game-venue-community-summary.test.ts`; source APK counter 50 |
| Status | **DEV_ACCEPTED_SOURCE** — Source50 DEV ACCEPTED (SHA `e4f124980abe6ca1109bc9b5102f37cb62ed393a`, release `r45430150776-a1`, PR693); device/OTA/iOS PARTIAL; UAT=NOT_TESTED; #522 PARTIAL |

## R-17 · Native managed game photo editor (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameCoverEditor` / `GamePhotoSelection` / OwnedGameSummary; GET/PUT/DELETE `/games/:gameId/cover` requirePrincipal / requirePrincipalMutation + OpenAPI NativeBearer; `GET /media/game-covers/:key` optional guest `{}` + cookie/bearer; hasCover own-slot semantics; 512 KiB game derivative; CAS/idempotency/moderation/CURRENT replay receipt |
| Entry | Authenticated managed summary `/games/manage/[id]` for draft or published current manager |
| Trigger | Explicit open editor (reopen allowed to reconcile unresolved work); select/crop/confirm preview then save; remove when hasCover; uncertain → «Обновить данные» before new write; receipt refreshes managed detail version; no auto-publish |
| Expected | Manager-only access; venue fallback URL does not enable remove; cross-game journal parks unresolved packet/key/version/bytes; actor/session/game/view/foreground permits fence picker/preview/mutate; expected OS picker handoff survives Android library background without reviving mutation permits; draft/preview/own-cover bound to immutable actor/game/view lease (route focus owns openView; real blur/unmount always releases including armed picker; picker AppState background distinct); openView release retires load/prep and converts in-flight send→UNKNOWN; post-token photo-command admission before mutate; dedicated CoverLockNoSendError preserves prior UNKNOWN (unrelated stale → accepted50 UNKNOWN); picker crop source retained for draft lifetime (transient derivatives cleaned per prepare; owned source lifetime held in a ref and retired directly on replace/cancel/reset/background/view-end/success — not via setState updater side effects that unmount may discard; never user-library URI); receipt refresh soft-keeps ready management shell + open editor mount (no loading unmount/reopen); CURRENT replace `hasCover=false` and CURRENT remove `hasCover=true` honest copy (no false save/removal close); sheet closes only on definite success; unresolved cover blocks publish/roster (dispatch+port gate) and converse same-game management lock; network/5xx retains packet until explicit reconcile/same-session retry; bearer headers only on exact game-covers path; late actor/game/view change ignores retired work; cookie Origin/CSRF preserved |
| Accessibility | Russian copy from web; DiscoverySheet + PrimaryButton/TextButton tokens; busy/uncertain announced; metadata load error retry; reconcile reachable after quarantine without painting old private access |
| Non-scope | New media backend/deps/migrations/permissions; device/OTA/iOS/full522 completion; PROD; Mode B READY/binding claim; independent QA not yet run |
| Evidence | Mobile unit `game-cover.test.ts` + `auth.test.ts` + management gate; API `cover-contract` + `native-game-management.foundation` cover case (7 foundation cases); source APK counter 51 retained as editor baseline under APK52 create-photo addition |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL managed game photo editor + APK52 create-time optional photo; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED / Device/OTA/iOS PARTIAL / not READY/ACTIVE |

## R-18 · Native create-game optional photo before publish (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `CreateGamePage` / `GamePhotoSelection` create→cover→publish; existing native51 `GameCoverCoordinator` upload owner; no new API/business rules |
| Entry | Authenticated create-game form (`/games/create` and venue sheet) |
| Trigger | Optional local select/crop/confirm or «Без своего фото»; explicit «Создать игру» after preview; omission keeps create→publish; confirmed photo uses create→cover-save→publish with fresh versions |
| Expected | Preparing/unconfirmed photo blocks «Далее» / create; failed/UNKNOWN create never uploads; failed/UNKNOWN cover leaves recoverable draft and never publishes (plain create-summary Publish is not omit/refresh — managed resolve/omit after authoritative cover read then separate publish; hold not permanent on honest omit); reconcile never chains cover/publish; expired start after create stops before publish; create-screen actor/session/view/foreground lease fail-closed and rechecked at cover/publish token boundaries (retired view keeps draft/reference, no next step; cover save uses openView permit without forced foreground); GamePhotoSelection stays mounted across preview↔edit with 3:1 crop preview and confirmed photo shown on create preview; production `gamePhotoSelectionLive` (generation + asset/crop/preview identity) retires stale confirm/pick/crop before parent mutation; real route/view departure clears parent selection; unresolved cover still blocks draft publish CTA; venue/default fallback when omitted |
| Accessibility | Accepted-web Russian copy; existing PrimaryButton/TextButton tokens; status for preparing/confirm/omit; recovery link to managed summary after failed create-photo |
| Non-scope | New endpoints/deps/modules/design; venue photo suggestions (#507); PROD; Mode B READY claim; device/OTA/iOS completion |
| Evidence | Mobile unit `create-game-ui.test.ts` + `game-management.test.ts` + `auth.test.ts` + `game-cover.test.ts`; source APK counter 52 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL APK52 create-game photo Root FIX5 preQA; UAT=NOT_TESTED; not READY/ACTIVE |

## R-19 · Native game-detail active chat entry (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameDetailPage` confirmed membership + published/`endsAt` window + `getGameChat` active only; native `GET /games/:id/chat` via existing `native-api.gameChat` / Messages parser; destination `/messages/game/[id]` unchanged |
| Entry | Authenticated `/games/[id]` after participation detail settles |
| Trigger | Focus/foreground lease; eligibility (confirmed or paginated `/me/games`) before private chat-header GET; explicit «Чат игры →» press with rendered actor/game/view/foreground permit + live window recheck |
| Expected | Guest/loading/denied/closed hide the link; failed proof/read has no stale positive and can retry; never organizer id / createdByMe / pending / invitation as membership; never focuses Messages inbox/thread merely to probe; probe is chat header only (no members/messages/receipts/mutations); destination refetch remains authoritative for revoked membership or ended game |
| Accessibility | Accepted-web Russian «Чат игры →»; existing TextButton/card tokens; large-text/safe-area retained |
| Non-scope | New messaging policy/API/design; Messages destination changes; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Mobile unit `game-chat-entry.test.ts` + `auth.test.ts`; source APK counter 53 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native game-chat entry; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-20 · Native game-chat member profile and safety actions (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameConversation` / `ConversationSafety` game reportContext; existing `POST /v1/reports` + block routes via `requirePrincipalMutation`; native `SafetyCoordinator` / `safetyWire` / bearer `safetyMutation` |
| Entry | Authenticated active `/messages/game/[id]` with loaded members and verified own public-player id |
| Trigger | Explicit select of another loaded member → single selected-member safety host; profile; block/unblock; player report; message report after fresh sharing consent |
| Expected | Own member and closed/unreadable chat offer no safety host; only loaded live nonempty messages by selected member matching current chat conversation id; wire uses `gameId` XOR (not plus) DM `conversationId`; no excerpt/author/credentials on wire; retired selection/game cannot delayed-dispatch; UNKNOWN keeps original packet; recovery opens original game/DM/profile target; personal block does not revoke membership or suppress game-chat send/history; existing DM/profile safety unchanged; background→return retires selection and blocks new member safety until a successful full game source (incl. members) for the current foreground epoch — cached ready detail / catchUp alone never enables |
| Accessibility | Accepted-web Russian copy; existing TextButton/Modal tokens; close restores focus to member trigger |
| Non-scope | Backend/deps/new navigation/framework; recommendations/friendship cookie routes; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Source APK counter 54; root repair3 (foreground full-source freshness barrier) + repair2 (absent-command target, game safety lifetime/permit, member-focus fence) + bounded safety/messages/auth checks; independent QA not yet run |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native game-chat member safety; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-21 · Native game-chat Open game navigation (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameConversation` header `href=/games/<encoded id>` «Открыть игру →»; native existing `gamePath` + `/games/[id]` detail |
| Entry | Authenticated ready `/messages/game/[id]` with matching loaded game-chat header (`chat.gameId === resource.id`) |
| Trigger | Explicit header TextButton «Открыть игру»; synchronous `router.push` of canonical game path only |
| Expected | Action only when resource kind is game and header gameId matches route id; never conversation id or prior-thread destination; guest/loading/error omit the control; DM and invitation retain existing controls; drafts/UNKNOWN message/safety packets unchanged; destination owns visibility/error; no POST/PUT/DELETE or participation side effect |
| Accessibility | Existing Russian «Открыть игру» TextButton / tokens; large-text/safe-area retained |
| Non-scope | Header title/time parity; comments; new controller/API/deps; safety54 changes; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Source APK counter 55; `messages.tsx` header wiring + twelve version pins; no new unit (sync route) |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native game-chat Open game; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-22 · Native public-game text discussion (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameDetailPage` + `CommentsSection(kind=game)`; existing game comment routes with narrow native principal admit (`requirePrincipal` / `requirePrincipalMutation`; dispatch `{venue,game}`); same moderation/CAS/idempotency/records |
| Entry | `/games/[id]` when currently displayed game is `status=published` and `visibility=public` (no start-time/participation gate) |
| Trigger | Guest reads roots/replies; authenticated create root/reply, edit/delete own live roots when server `canCreate`+`mine`; order/pagination; optional author safety for non-own public author |
| Expected | One-level replies only; text-only (never emit `photoIds`); guest `canCreate=false` / no write; login returns to canonical game path without auto-post; root tombstone preserves replies; no game comment-as-venue_community report; single selected `NativeSafety` author host; frozen UNKNOWN same-key recovery; actor/game/view/authority-revision retirement; safety clears cached publication/source revision immediately even when view inactive (no offscreen read; refresh only focused+foreground); pending original dispatch permit never revalidates after source-authority barrier (explicit same-key reconcile only); no silent guest fallback after 401/block — idle retired auth offers explicit «Загрузить обсуждение как гость» |
| Accessibility | Accepted-web Russian copy («Вопросы об этой игре…», order, Читать полностью); existing Onest/theme/control tokens; four-line collapse; `/games/[id]` Page uses existing `keyboard` for inline discussion inputs (iOS KeyboardAvoidingView; Android unchanged) |
| Non-scope | Photos; reply edit/deeper threads; venue community mount; new moderation policy; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Source APK counter 56; `game-comments*` owner/UI + API comments adapt; focused `game-comments.test.ts` + comments unit/disposable/moderation native path; twelve version pins; staticfix5 scope narrowing + offscreen safety clear + Page keyboard |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native public-game discussion; Root precheck staticfix5 (nullable scope + offscreen safety cache clear + Page keyboard) SOURCE_PENDING only — not tests/device/QA results; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-23 · Native friendship lifecycle — profile actions + Friends lists (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `FriendsPage` + `ProfileFriendship`/`FriendActions`; existing friendship routes with narrow native principal admit (`requirePrincipal` / `requirePrincipalMutation`); same server records/policy/IDs/decimal versions/cursors |
| Entry | Own-profile «Друзья» → `/friends` (three tabs); ready public-player profile friendship section; login return bare `/friends` never auto-acts |
| Trigger | Capabilities before private list/state reads; request/accept/decline/cancel/remove only when server capabilities permit; remove confirmation dialog; pagination next page; explicit refresh |
| Expected | Prerequisite vs unavailable when `friends=false`; redacted peer stays «Игрок недоступен»; frozen UNKNOWN same-key recovery; actor/session/tab/peer/foreground/view/safety fences; no friendship=messaging entitlement; no search/`q` UI |
| Accessibility | Accepted-web Russian copy; existing Onest/theme/44px tabs/buttons/avatar/dialog/back |
| Non-scope | Recommendations; bottom-nav destination; messaging entitlement; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Source APK counter 57; `friendships*` owner/UI + API controller/OpenAPI nine-op NativeBearer + friends-s1 native journeys; focused `friendships.test.ts` + auth/entry `/friends`; twelve version pins |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native friendship lifecycle; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-24 · Native public game recommendation to existing friend (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameRecommendationButton` + `game-recommendations.ts`; existing FR-3A POST `/games/:id/recommendations` + GET `/me/game-recommendations` with narrow native principal admit (`requirePrincipalMutation` / `requirePrincipal`); same server eligibility/privacy/rate/idempotency/friendship authority; hide/withdraw native admit is R-25 |
| Entry | `/games/[id]` when displayed game is published+public+upcoming and social `gameRecommendations` capability permits |
| Trigger | Explicit «Посоветовать другу» → accepted-friend picker → explicit «Отправить совет»; guest opens login return to canonical game path; never auto-send on open/login/return/foreground |
| Expected | Advice ≠ invitation/seat; capability-off/guest/empty/error/disabled states; frozen UNKNOWN same-key hold; read-only sent-list refresh + bounded explicit next-page (sparse empty+cursor; nonempty first page then later facts remain inspectable — no permanent first-3 window) cannot settle UNKNOWN (empty/match/partial/fail alike); original-packet recovery focus stays reachable for in-flight sending|UNKNOWN on A that becomes ineligible mid-flight, and actor-owned post-unlock warning remains focusable/ackable on remount of now-ineligible A (and navigate-to-B with clear original-game context; no silent no-op controls); explicit unlock → outstanding warning ack → only then a new deliberate command with new key; actor/session/view/foreground + exact packet fences; stale unlock callbacks ignored; 200 existing and 201 new share neutral «Совет записан…» (never claim new delivery from existing active row) |
| Accessibility | Accepted-web Russian copy; existing Onest/theme/OutlineButton/Modal/48dp targets; large-text retained |
| Non-scope | Messaging; service/policy/production migration; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Source APK counter 60 (numeric pins unchanged this slice); `game-recommendations*` client/coordinator/UI + controller/OpenAPI send+list NativeBearer + disposable fixture applies existing 0072 for native session tables; focused `game-recommendations.test.ts` |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native public-game recommendation QA address3; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED / DATA_NOT_TESTED until bounded fixture |

## R-25 · Native My Games received/sent recommendations + hide/withdraw (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `MyGamesPage` + `GameRecommendationsSection`; existing FR-3A GET `/me/game-recommendations` + POST hide/withdraw with narrow native principal admit (`requirePrincipal` / `requirePrincipalMutation`); same service/policy/migrations/business rules; strict `{expectedVersion:number}` + Idempotency-Key; cookie Origin/CSRF retained |
| Entry | Authenticated `/my-games` — received advice beside matching hub game cards or compact remainder; sent under «Мои советы» |
| Trigger | Focused My Games surface loads lists; explicit «Скрыть» / «Отозвать совет» / «Открыть игру» / next-page; never auto-hide/withdraw/join on open/login/remount/foreground |
| Expected | Advice ≠ invitation/seat/participation; capability-off/prerequisite/guest/empty/error/sparse empty+cursor honest; UNKNOWN preserves exact original decision packet — read-only list refresh (including missing hidden received) never settles UNKNOWN; unlock → outstanding warning ack before new command; actor/session/view/foreground + exact packet fences; account switch/logout invalidate; no backend/deps/business-rule duplicates |
| Accessibility | Accepted-web Russian copy; existing native My Games layout/tokens/OutlineButton; large-text/safe-area retained |
| Non-scope | Changing participation/invitation logic; game-detail send coordinator redesign; PROD; device/OTA/iOS completion; Mode B READY claim |
| Evidence | Source APK counter 61; `my-game-recommendations*` coordinator/UI + hide/withdraw OpenAPI NativeBearer + disposable native hide/withdraw role/version/cookie fences; focused `my-game-recommendations.test.ts` |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native My Games recommendations; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-03 · MyGames invitations filter + in-card decisions (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `MyGamesPage` invitations composition + existing native Messages invitation detail/accept/decline; `GET /me/invitations` requirePrincipal + OpenAPI NativeBearer on that list only |
| Entry | Authenticated `/my-games` relation chip «Приглашения» (stays on MyGames; not Messages redirect) |
| Trigger | Idle load of invitations source; explicit chip filter; one selected inline panel leases Messages focus; accept/decline only with fresh detail acceptanceContext |
| Expected | Invite rows union by real gameId with managed/parts/own/reminders; invites in `all`; invites filter invitations-only; pending loaded-count/+ while cursor open; accepted/declined/expired visible without fake participation; private game GET 404 keeps safe invite card; UNKNOWN keeps original key; post-receipt reloads invitations+participations once |
| Accessibility | Chip badge for loaded pending; single active decision panel; Russian status/action labels; large-text/safe-area retained |
| Non-scope | Trainer profile; create/revoke/organizer invitation lists; PROD; full parity/OTA/iOS claims |
| Evidence | Mobile unit `my-games.test.ts` / messages·postgame; API `native-messages.foundation` list NativeBearer cases; source APK counter 27 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 MyGames invitations source; not VERIFIED_SOURCE / not device PASS / empty account ≠ invite action UAT |

## R-04 · Postgame attendance clarification / PG-2 disputes (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameResultsComposition` clarification tab + existing attendance-dispute API; native `postgame` / `postgame-coordinator` / `postgame-disputes` on `/my-games/[gameId]/results` |
| Entry | Authenticated results screen section «Уточнение» beside attendance; own «К уточнению» / roster «Открыть уточнение»; organizer multi-select by display name. MyGames own attendance row: value + late + human Russian source + version + pending notice; open dispute → «Уточнение открыто →» → `/my-games/[gameId]/results?section=clarification` (gameId+section only; no contextId/disputeId/text) |
| Trigger | Explicit create («Оспорить отметку» / «Попросить уточнение»), respond/correct, withdraw, help, resolving ACK, history; no silence/auto-help/auto-ACK. Deep-link reveal is GET/selection only — never auto ACK/submit/dispute/reply/retry UNKNOWN |
| Expected | Server `canDispute`/`canRespond`/`canWithdraw`/`canRequestHelp`/`canAcknowledgeCurrent` + writesEnabled only; missing-mark `challengedVersion` 0; correction keeps OPEN; withdraw ≠ agreement; help requested ≠ case linked; resolving ACK requires both dispute fields and matching `resolvedDispute` receipt; ordinary ACK unchanged; selection/draft fences; UNKNOWN exact-packet retry; bounded history limit, no cursor. Fresh results decide open clarification availability (stale closed dispute shows current no-open state). `section=clarification` deliberately reveals «Уточнение» via content-relative section onLayout after results layout settles (actor/session/game/section visit key; no late jump after route/target retire; feedback/clarification/normal flips preserve prior APK41 feedback reveal) |
| Accessibility | Named participant/action/result; keyboard-safe scroll; focus return to initiating control; busy/error/UNKNOWN announced; screenreader heading focus on deep-link reveal; safe areas and Back preserved |
| Non-scope | Public comments/peer feedback/admin case resolution UI; PROD; APK42 binary/device claim |
| Evidence | Mobile unit `my-games.test.ts` / `postgame-feedback.test.ts` / `postgame-disputes.test.ts`; API `game-attendance-disputes.disposable` cookie + native bearer; source APK counter 42; layout-driven `section=clarification` reveal (onLayout, not ScrollView measureLayout) |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 native PG-2 disputes + own-attendance clarification nav source; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-05 · Postgame private personal notes (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameFeedbackPanel` notes + Astra High review; existing `PUT/GET/DELETE /games/{id}/notes/{context}`; native same root `PostgameCoordinator` |
| Entry | Authenticated `/my-games/[gameId]/results` section «Заметки» after attendance/clarification when `canCreateNote` or own notes exist (incl. known direct GET after results denial) |
| Trigger | Explicit create/edit/delete only; participant select «Выберите»; irreversible tombstone confirm; no auto-write on mount/reauth |
| Expected | Text max 500 trimmed nonempty; expectedVersion 0 create / current edit / positive DELETE; `note.allowedActions` after manager revoke independent of roster/create; UNKNOWN exact packet/key; conflict keeps draft + «Обновить заметку»; logout/different actor wipe private drafts/text; same-account reauth restores known refs without autowrite; absent/`installed=false` feedback disables Notes honestly; cold start without retained own-note refs cannot discover notes (existing unfinished product limit) |
| Accessibility | Named participant/actions; keyboard-safe scroll; busy/UNKNOWN announced; large font / safe areas via existing Page |
| Non-scope | Public review/report/reply/Cases/trainer/rating/media; listing `/me/notes`; results ACL widening; PROD; APK31 binary/device claim |
| Evidence | Mobile unit `postgame-notes.test.ts` / postgame; API `game-feedback.disposable` native notes lifecycle (nonplaying secondary manager); source APK counter 31 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 native private notes source; full app still PARTIAL; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-06 · Postgame private peer feedback (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameFeedbackPanel` peer + Astra High review + web `GameReviewsHistory`; `POST /games/{id}/reviews`, `GET /me/reviews`, `PUT /reviews/{id}/reply`, `POST /reviews/{id}/report`; native same root `PostgameCoordinator` + `postgame-feedback` |
| Entry | Authenticated `/my-games` «Отзывы» → «Обратная связь» hub private received/sent history (web GameReviewsHistory parity; works without preloaded game cards); row → `/my-games/[gameId]/results?section=feedback` (gameId+section only). Same-game `/my-games/[gameId]/results` section «Как вам встреча?» — modes Игроку / Полученные / Отправленные; history also when full Results denied |
| Trigger | Hub: explicit open + direction + «Показать ещё» / row navigation only (GET `loadReviews`); create/reply/report stay on results with initially-off share consent; no auto-write on mount/reauth; UNKNOWN exact packet retry only |
| Expected | Hub: both directions, page limit20/exact cursor, loaded count, per-row reply belonging to that row, honest empty/auth/unavailable/error, no game-title invention, no private text/name in URL, GET never settles UNKNOWN; results `section=feedback` prefers visible history lane without writing draft.mode and deliberately reveals «Как вам встреча?» via content-relative section onLayout after results layout settles (one visit key; no late jump after route/target retire; manual browsing preserved). Create only from current `peerSubjects`/`canCreatePeer`; ratings without preselect; comment≤500 + tags; reply `expectedVersion` = reply.version\|0; report exact `review.version` + `gameId` + `shareReviewWithSupport:true`; canReport independent of writesEnabled; consent reset on revision/409 with detail preserved; non-peer rows parsed not rendered as peer; no public rating/skill/attendance change |
| Accessibility | Named recipient/rating/consent/result; hub sheet heading/loaded count; keyboard-safe scroll; busy/UNKNOWN announced; existing tokens/safe areas |
| Non-scope | PATCH edit UI; org/training create UI; public review/Cases; note listing; PROD; APK41 binary/device/iOS/OTA claim |
| Evidence | Mobile unit `my-games.test.ts` + `postgame-feedback.test.ts` / notes·postgame; API `game-feedback.disposable` 7th native peer lifecycle; source APK counter 41; layout-driven `section=feedback` reveal (onLayout, not ScrollView measureLayout) |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 native peer feedback + hub private history source; full app still PARTIAL; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-09 · Native exact-game venue experience private/public + Profile own history (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameResultsComposition` + `VenueReviewComposer` + `OwnVenueReviews`; `GET /me/venue-reviews`, `GET /me/venue-reviews/{id}`, `GET .../eligibility`, `POST .../consent-preview`, `POST /me/venue-reviews`, `POST .../commands` (`submit_revision`/`withdraw`); native `venue-experience-composer` + `own-venue-reviews` + same root `PostgameCoordinator` |
| Entry | **Fresh create:** authenticated `/my-games/[gameId]/results` after feedback — exact current game + matching game-detail venue; guest returns to same results path after sign-in; pending original-operation recovery uses immutable packet gameId/venueId on that route (independent of live venue/results readiness). **Own history/edit/withdraw:** authenticated `/profile` «Отзывы о площадках» — private owner list; owner-packet UNKNOWN recovery stays on Profile (no results CTA) |
| Trigger | Explicit «Оставить отзыв о площадке» when eligibility basis for this game is `may_submit`; private Save or public consent-preview then Save; no autosend; pending reopen «Посмотреть отправку» (open only, zero POST) — create keeps immutable results gameId via `venueExperiencePendingRecoveryTarget`; owner command uses actor-scoped Profile nav intent (`requestOwnVenueHistoryNavIntent` → `/profile` → consume once on verified focus → GET-only open; never game URL / sentinel `own-venue`). Profile: open history → selected re-GET before edit; withdraw confirm independent of edit window/game history |
| Expected | **Public venue card gallery (web parity):** preview `limit=5`; CTA «Все отзывы · N» iff `publishedCount > preview.length`; DiscoverySheet «Отзывы о площадке» independent first page `limit=20`; «Ещё» exact server `nextCursor`; `PublicVenueReviewsGallery` reviewHandle dedupe, double-tap/consumed-cursor busy fence, late close/venue-change epoch retirement, more-error retry without dropping rows/cursor; credential-omit `experienceReviews` only — no report/appeal/write. **Create/own:** Private `self_draft` default; public shows exact projection + initially unchecked consent; create binds venueId/gameId/audience/text/topics/basis versions (+ consent hash for public); receipt private null token / public non-blank intake token — private incl. `revision_waiting` = saved-only-you (no moderation claim); public pending = awaiting review; older published may remain; success copy on receipt card only (no duplicate contradictory notice); **venue ACK early-returns** after owned-composer settlement (like public-role ACK) — no generic global notice / `loadResults` / `loadReminders` / own refresh; `finally` still clears inFlight + fresh bind; **confirmed own receipt** on verified actor + exact route game + active original composer renders via shared Entry frame **before** fresh liveVenue/results admission gates (independent of results ready or live venue availability; no new rights/publication claim; closes only on user action; no resurrection after close); UNKNOWN original packet with explicit «Результат отправки неизвестен» + deliberate «Повторить исходную отправку» (plain Russian same text/action + closable pending — no internal key/application terms); expired retention = status + no send; eligibility help closed own-key Russian Map reasons / neutral fallback (never raw codes; prototype keys `__proto__`/`constructor`/`toString` stay null); global prepare ownership + draft/consent fence across eligibility await; conclusive business 422 keeps venueNotice through automatic eligibility reread (`preserveNotice`, fresh admission + explicit reconfirm, latest input kept); Close/Back hides pending view without dropping journal; same-origin reopen + explicit replay only; **close cancelled opening eligibility** bumps `venueEligibilityGen` and resets `venueProbe`+`venueEligibility` to recoverable idle (not phantom loading) — late opening response fenced; **focus-bound Entry probe** via production `venueExperienceEntryProbeTarget` (focused + verified actor/session + live venue + ready results + composer closed + no pending venue journal) — normal effect fences `routeFocused` so blurred kept-mounted close/result/reauth changes issue zero GET; `useFocusEffect` setup with stable `[owner, gameId, auth.participation]` deps fresh-probes from current owner/participation snapshots on focus return (idle card not stuck); no results/composer/eligibility in focus deps (ordinary rerender must not retire surface); open owns its load (no Entry double); coordinator same-target loading dedup; route blur/unmount retires only **THIS focused lifetime's** captured `VenueExperienceRouteOwner` (actor/session/game/venue/gen via `captureVenueExperienceRouteOwner` / `ownedRouteRef`) through gen-scoped `retireVenueExperienceSurface` — cleanup must not rebuild expected from a live `getSnapshot()`; open-after-focus still retires pending prepare; UNKNOWN lock kept; stale same-game/actor cleanup cannot close newer surface; ordinary rerender does not close; no return-focus on departed route; eligibility reread compares `venueExperienceBasisAuthority` and drops hash/consent on changed/missing/unusable basis without destroying text/topics/audience (deferred preview cannot restore); submit eligibility awaits join `venueEligibilityGen` so newer load deny/version wins — deferred original allow after newer deny still zeroPOST with deny retained; journal-wide 24h first-dispatch age fence (private/public/venue) incl. AuthCoordinator post-token recheck — fail-closed on boundary/expired/missing/invalid/backwards; **fresh venue post-token authority fence** (`venueFreshDispatchBind` / `freshVenue` on local permit): after awaited token and before `postgameMutation`, retired auth/surface/editor/consent/basis/read gen fail closed even when key/inFlight/age still match — no permission rebuild from reauth snapshot or frozen body; preserves UNKNOWN packet/key/body/age/lock; explicit original UNKNOWN retry is retention-only (distinct from fresh); close/reopen alone never retries; no late POST/key rotate; missing eligibility anchor fail-closed; result unknown, status on site; no optimistic publication; CommandReview never shows dead private-modal CTA for venue (MyGames navigates to original results); Packet access via `isVenueExperienceCreatePacket` / `isVenueExperienceCommandPacket` discriminants (not kind-string-only). **Own history:** ≤50 incomplete private list; Profile entry «Отзывы о площадках» / «Этот список видите только вы.» / button «Открыть отзывы»; pending private status «Личный черновик» + «Эту версию видите только вы.» (no moderation/publication claim); public pending status «На проверке»; edit audience copy matches current choice; UNKNOWN retry named by real action («Повторить сохранение» / «Повторить запрос на снятие»); selected pending-first revision edit with public consent re-checked; distinct `venue-experience-command` for `submit_revision`/`withdraw` with **local expected `reviewHandle` ACK metadata** (from selected/list DTO — never a wire body field; wrong-handle ACK keeps UNKNOWN same key/body/age); withdraw needs no gameId/admission; **WithdrawConfirm** separates sending(busy) from UNKNOWN(pending actionable Retry within 24h); hide (not cancel) preserves journal; **history sheet Close/Back/escape** usable while sending (composer/WithdrawConfirm parity) — hides surface, retains immutable journal key/body/age; **edit 409** sets `ownVenueReadRequired` without auto-GET authorize — explicit selected reread usable without receipt, preserves unsent text/topics/audience, clears consent/preview, requires deliberate reconfirm; **active selected editor** keeps `ownVenueReadRequired` across list GET (only matching selected GET clears); list GET may clear withdraw-row conflict; **deferred one list GET** after `inFlight` cleanup when same history surface gen still demanded (open-while-sending → settle → ready; close/account-switch → zero late GET); **writePrepare release flushes** correctly-scoped deferred demand (revision open-history-during-send must not stay idle after reservation cleanup — dispatch.finally alone is insufficient while prepare still held); **competing own mutation** (withdraw dispatch + withdraw/revision ACK) invalidates `ownVenueSelectedGen` and rejects selected responses older than accepted mutation state — outstanding Edit GET cannot restore withdrawn text/editor/row after withdraw; **Profile focus retirement** via `captureOwnVenueHistoryRouteOwner` / `retireOwnVenueHistorySurface` (actor/session/history gen only — never newer reopen / create surface / ordinary rerender); selected GET binds requested/current own id+handle+canonical venue (`ownVenueSelectedMatchesRequest` + adapter id check) — wrong row fails closed without retargeting editor or clearing fence; card reread not locked solely by readRequired; absent/empty/error rows never imply deletion; GET never settles UNKNOWN |
| Accessibility | Named topics/audience/consent; keyboard-safe modal; busy/UNKNOWN announced; heading focus onShow; accessibilityEscape/Back; return focus to live Entry opener (`openerRef`/`liveRef`) after Composer unmount/commit — actor+game scoped, no cross-context privacy jump; FocusContext still remembered on open; no return-focus after route blur/unmount retirement |
| Unfinished | Native report/appeal/write from public gallery; physical UAT/iOS/OTA; full #522 venue parity; device/APK39 binary not claimed from this source |
| Evidence | Mobile unit `r4-parity.test.ts` (public gallery first20/exact cursor/dedupe/busy/late fence/more-retry + CTA gate) + `venue-experience-author.test.ts` + `own-venue-reviews.test.ts` + `postgame-retention.test.ts` (Profile history/selected edit/withdraw + create-packet distinction + 24h UNKNOWN; owner ACK handle/UNKNOWN retry/edit409 draft preserve + WithdrawConfirm pending≠busy; address8 deferred selected→withdraw fence + revision deferred list flush after prepare release + history close-while-sending journal retain; prior create receipt/private-vs-public + Packet typeguards; journal-wide 24h fence + deferred prepare/close + post-token retention); API `venue-reviews.disposable` — 6th native create + narrow owner list/detail admit; separate genuine native owner history case (list/selected/private+public revise/withdraw + guards); five original cookie cases exact; source APK counter 39 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 native public venue reviews gallery + own history/edit/withdraw source; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED / not full #522 |

## R-07 · Postgame private organization/training feedback (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameFeedbackPanel` organization/training + Astra High UX + web `GameReviewsHistory`; same `POST /games/{id}/reviews` (`kind=organization\|training`), `GET /me/reviews`, `PUT /reviews/{id}/reply`; native same root `PostgameCoordinator` + `postgame-feedback` |
| Entry | Authenticated `/my-games` hub «Обратная связь» lists all three private kinds in received/sent; same-game `/my-games/[gameId]/results` «Как вам встреча?» — modes Организатору лично / Тренировка beside peer; history Полученные/Отправленные show all three private kinds |
| Trigger | Explicit create (CommandReview + `experienceAssertion=i_experienced_this_game`); hub history remains GET-only; no public consent; no auto-write on mount/reauth/login; UNKNOWN exact packet retry only |
| Expected | Caps from current `canCreateOrganization`/`canCreateTraining`/`organizationRecipientDisplay` + `writesEnabled`; org score1–5 unset initially or comment≤500; training comment required, no score/peerRating/tags; recipient server-derived; kind-separated drafts; discrepancy omit when present/not_participant_manager, optional otherwise; FEEDBACK_DISCREPANCY_REQUIRED/UNEXPECTED preserve draft + Russian field message + re-review; reply reply.version\|0 all kinds; report remains received peer only; hub row reply stays bound to that review; no public reputation/skill copy |
| Accessibility | Named mode/recipient/score/comment/discrepancy; keyboard-safe scroll; busy/UNKNOWN announced; existing tokens/safe areas |
| Non-scope | Public role authoring/consent on this private surface; PATCH edit UI; backend/OpenAPI/schema; PROD; APK41 binary/device/iOS/OTA claim |
| Evidence | Mobile unit `my-games.test.ts` + `postgame-feedback.test.ts`; API `game-feedback.disposable` 8th native organization/training lifecycle (cases 1–7 bodies exact); source APK counter 41 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 native private role feedback + hub private history source; full app still PARTIAL; Discovery public role authoring already exists (R-06) — do not re-implement here; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## R-10 · Direct game details public organizer/trainer history read (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameDetailComposition` + `RoleReputationPanel` with `canWrite` omitted; PUBLIC `GET /games/:gameId/role-reputations/:role` + cursor handle GET; existing native `RoleReputationCoordinator` / `RoleLaneView` |
| Entry | Native `/games/:id` — training lane beside specified trainer identity; organization lane beside organizer; direct link, no Discovery expand required |
| Trigger | Mount on loaded public/private game detail; game/role change retires late replies; guest credential-omit |
| Expected | Organization always; training only `trainer_led` with actual `game.trainer`; separate lanes even when same person; null/unavailable ≠ 0 games; loading/error/retry/empty/`nextCursor` with exact gameId+roleHandle; no «Поделиться опытом» on this surface; «Ответить или пожаловаться» keeps game origin; Discovery author CTA + profile read-only unchanged |
| Non-scope | New author mode; ParticipationArea/rights changes; backend/auth/contracts; PROD; device/APK43 binary claim |
| Evidence | Mobile unit `role-reputation.test.ts`; source APK counter 43 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL game-detail read parity; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## G-01 · Public game detail system share (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameDetailPage` + `GameShare` label «Поделиться»; native catalog `GameShare` in `game-card.tsx` (RN `Share.share`, press lock, dismiss/error notice, selectable `publicGameUrl`) |
| Entry | Native `/games/[id]` ready body only — beside basic identity (title/status), before media/terms |
| Trigger | Explicit press; shown only when loaded `game.id ===` route id and `canShareGame` (published + public) |
| Expected | Same canonical fixed-DEV-origin `/games/:id` message as catalog; optional visible Russian title on detail; catalog stays icon-only; remount key = actual game id (no local notice transfer across games); no auth/query/private/contact params in URL; no autoshare/fetch/mutation |
| Accessibility | Named control (`Поделиться` when titled); polite dismiss/error live region; selectable fallback URL on failure; existing outline tokens (no white-on-green) |
| Non-scope | Catalog redesign; backend/deps; device/share-sheet/a11y proof; PROD; Mode B READY claim |
| Evidence | Existing `presentation.test.ts` `canShareGame` cases; source wiring in `[id].tsx` + exported `GameShare` |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL detail share; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## G-02 · Specific-trainer public games catalog link (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GamesDiscoveryPage` `/games?trainer=<32hex>` + list `trainerRoleHandle` on `GET /v1/games`; map intentionally unsupported for trainer wire with honest list-only copy |
| Entry | Trusted public native `/games` and `/games/map` route context — already-valid web link, not a trainer directory or profile CTA |
| Trigger | External/public intent or in-app list↔map/back carrying optional `trainer` query |
| Expected | Exact 32 hex (case-insensitive → lowercase); host/origin/encoding/scalar/duplicate guards unchanged; invalid length/non-hex/array/duplicate/injection fail-closed without untrusted list requests; list filter identity + paging/bookmark include trainer and do not mix trainers; city/day/activity/level preserved; copy «Тренировки выбранного тренера» + clear «Все тренировки» clears trainer only; map retains trainer in route context, does not send `trainerRoleHandle` into map games load, shows accepted honesty notice; back to list restores same trainer; no writes / backend / deps / URL-guard weakening |
| Accessibility | Polite live region for trainer helper + map honesty; existing Discovery tokens/TextButton |
| Non-scope | Trainer directory/profile button; map API/server changes; ordinary «С тренером» activity chip redesign; PROD; device/OTA/iOS; Mode B READY claim |
| Evidence | Mobile unit `maps.test.ts` + `public-api.test.ts`; wiring in `maps.ts` / `public-api.ts` / `app/games/index.tsx` / `app/games/map.tsx` |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native trainer-link parity; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## P-07 · Own saved game-contact preference read/save/remove (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `GameContactPreference.tsx` + `GET/PATCH /v1/me/game-preferences`; native `game-contact-preference.ts` / profile card; PATCH NativeBearer via `requirePrincipalMutation` only |
| Entry | Authenticated `/profile` — bounded «Контакт для игр» card alongside own profile / settings (not full Settings redesign) |
| Trigger | Explicit load on idle; Save trimmed 1…320; separate Remove when saved contact present; no auto-write on mount/login/reload/back |
| Expected | Server version CAS + Idempotency-Key; empty draft ≠ save(null); unchanged/empty disables Save; 409 → keep draft + explicit reread; UNKNOWN exact packet/key retry; actor/session fence late A→B; logout/forget clears; does not push over user-edited creation form (next ordinary create GET remains authoritative); existing games/directory unchanged |
| Accessibility | Named field + Save/Remove; busy/UNKNOWN announced; existing profile-card tokens |
| Non-scope | Full Settings parity; device/APK44 binary/iOS/OTA; OpenAPI rewrite; PROD; full #522 |
| Evidence | Mobile unit `game-contact-preference.test.ts` + `auth.test.ts`; API `native-game-management.foundation` preference lifecycle; source APK counter 44 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL native preference parity; not VERIFIED_SOURCE / not device PASS / UAT=NOT_TESTED |

## P-04 · Own profile «Ищу игру» enable/edit 1h|3h / stop (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `ProfilePage.tsx` changeLooking + `PUT/DELETE /v1/me/looking-for-game`; native `profile.ts` / `looking-for-game` / `own-profile` LookingForGameCard; narrow NativeBearer on those two ops only |
| Entry | Authenticated `/profile` own-profile card — «Игровое намерение / Ищу игру» after public data, before messaging |
| Trigger | Explicit Изменить/Включить/Выключить only; form area draft from looking\|profile area; TTL chips 60\|180 (default 180); no auto enable/renew on mount/login/foreground/expiry |
| Expected | Profile city mandatory (no catalog city/GPS); PUT always sends ttlMinutes 60\|180; looking version CAS separate from SocialProfile version; DELETE empty `{}` / inactive version0 valid; receipt updates nested lookingForGame only; dirty name/level/area/bio preserved; serialize with profile/avatar/cover/policy; UNKNOWN exact packet/key retry; 409 → fresh GET + reconfirm; genuine expiry from server expiresAt + local clock/foreground display |
| Accessibility | Status + CTA group; sheet form; busy/unknown pending copy; large-text row layout |
| Non-scope | Radar/GPS; catalog visibility; socialEligible repair; trainer; formatKeys UI; PROD; APK26 binary |
| Evidence | Mobile unit `looking-for-game.test.ts` / profile·auth; API `native-players.foundation` bearer looking cases; source APK counter 26 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 looking-for-game native parity source; not VERIFIED_SOURCE / not device PASS |

## P-05 · Own trainer profile create/edit/deactivate/reactivate (#522)

| Field | Content |
| --- | --- |
| Authority | Accepted web `ProfilePage.tsx` «Я тренер» + `TrainerProfileEditPage`; `PUT /me/trainer-profile` + `POST /me/trainer-profile/deactivate`; native `trainer-profile.ts` / `own-profile` card + `/profile/trainer` editor; narrow NativeBearer on those two ops only (GET already admitted) |
| Entry | Authenticated `/profile` own-profile card — «Тренерский профиль» immediately after «Личные сообщения» |
| Trigger | Explicit Switch (off→editor; on→deactivate), «Редактировать» / editor Save / «Отключить»; no auto write on mount/refresh/reauth |
| Expected | Full TrainerProfile DTO for CAS (not thin OwnTrainer); create omits expectedVersion; edit/reactivate/deactivate use trainer version; `selfDeclared:true` only on user save; name≤80 / bio≤1000; disclosure «Информация заполнена пользователем»; saving activates; deactivate leaves existing game management/history; after ACK refresh social.trainer + invalidate game-create ownTrainer; UNKNOWN exact packet/key retry; 409 keeps draft + requires authoritative refresh; genuine 404 = absent; competing mutations disabled while command/stale |
| Accessibility | Named Switch + helper; card/editor error+retry; busy/unknown pending copy with reconcile CTA; system live region |
| Non-scope | Certification; private contact; catalog-consent expansion; gameplay/role history changes; PROD; APK27 binary |
| Evidence | Mobile unit `trainer-profile.test.ts` / own-profile·game-management; API `native-game-management.foundation` native create/edit/off/reactivate + ten LOCAL fixture routes; source APK counter 28 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 trainer-profile native parity source; not VERIFIED_SOURCE / not device PASS |

## R-02 · Public player profile role history (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web `PublicPlayerProfile` dual `RoleReputationPanel` + PUBLIC `GET /players/:publicPlayerId/role-reputations/:role`; native profile gate then direct lanes |
| Entry | Native `/players/[publicPlayerId]` after `PlayerProfile` + contact, before safety — only when peer detail already loaded |
| Trigger | Mount on authorized loaded peer; peer/scope change clears prior reviews immediately |
| Expected | Separate organization then training lanes; confirmed-history / published-review wording unchanged; null/unavailable ≠ 0; player-scoped cursor pagination with role/roleHandle binding; preserve safe list on paging failure; clear on privacy/unavailable/peer change; no write/reply/report CTA; no fake gameId |
| Non-scope | Role-review authoring; game-card disclosure redesign; auth/backend/contracts; PROD |
| Evidence | Mobile unit `role-reputation.test.ts` / `public-api` / players composition; source APK counter 25 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL profile read parity; not VERIFIED_SOURCE / not device PASS |

## R-26 · Native create-game new venue (POST /venues) (#522 PARTIAL) · NATIVE63

| Field | Content |
| --- | --- |
| Authority | Accepted web `CreateGamePage` new-venue fields/copy; existing `POST /v1/venues` find-or-propose; Owner #522 NATIVE63 / OD-017 |
| Entry | Authenticated create-game form (`/games/create` and venue sheet) — explicit «Добавить площадку» |
| Trigger | One explicit submit with immutable body+Idempotency-Key; actor/session/view/foreground/context lease captured before await and rechecked after token |
| Expected | Native bearer via `requirePrincipalMutation` (cookie Origin/CSRF retained; mixed/invalid bearer fail-closed). 200 reuse / 201 unverified admit into draft only (preserve other fields/photo; no auto create/publish). 409 `VENUE_POSSIBLE_DUPLICATE` shows candidates for explicit existing selection or return to field edit — never treat conflict as created; confirm-distinct unfinished. Selection copy follows outcome/lifecycle (reused verified ≠ «новая непроверенная»). UNKNOWN holds exact packet+city (navigate-away → refocus explicit same-body POST; changed city/session refuses without discard/auto replay/no name guess). Explicit same-packet recovery mints a new dispatch attempt: a retired prior completion must not hold/clear/overwrite newer sending/unknown/results (no auto resend). Optional official venue photo proposal is R-27 (separate effect after canonical id) |
| Accessibility | Accepted-web Russian labels; existing GameField / PrimaryButton / OutlineButton tokens (candidate select uses OutlineButton disabled); Back/safe-area retained |
| Non-scope | confirm-distinct write; PROD; Mode B READY claim; device/OTA/iOS completion; versionCode bump (release agent) |
| Evidence | Mobile unit `new-venue.test.ts` + `create-game-ui.test.ts` + `game-management.test.ts`; API `venue.catalog-dedupe` bearer case; OpenAPI NativeBearer on createVenue only |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL NATIVE63 source; UAT=NOT_TESTED; not READY/ACTIVE |

## R-27 · Native optional official venue photo proposal (#522 PARTIAL) · NATIVE64

| Field | Content |
| --- | --- |
| Authority | Accepted web `useVenuePhotoCandidate` / `VenueCandidatePhotoField` + `POST/GET/DELETE` venue-photo-candidates; Owner #522 NATIVE64 / OD-017 |
| Entry | Authenticated create-game «Новая площадка» panel — optional photo block separate from game-cover |
| Trigger | Local pick → 3:1 prepare 1200×400 → rights/evidence confirm; upload only after real POST venue success (`afterCreate` / `submitForVenue`); explicit status refresh / pending withdraw |
| Expected | Four routes principal opt-in (`requirePrincipalMutation` / `requirePrincipal`); cookie Origin/CSRF retained; mixed/invalid bearer fail-closed. Same source/credit/permission evidence + rights v1 as web. Private awaiting_review preview/status/withdraw; 200 foreign reuse → server 404, venue admission retained; photo/game never auto-chained. UNKNOWN holds exact key — no auto replay. 409 catalog select never starts upload |
| Accessibility | Accepted-web Russian copy; existing GameField / PrimaryButton / OutlineButton tokens; status for preparing/sending/settled |
| Non-scope | confirm-distinct; Admin/gallery domain changes; new DB/storage; game-cover semantics; PROD; Mode B READY; device/OTA/iOS; versionCode bump (release agent) |
| Evidence | Mobile unit `venue-photo-candidate.test.ts` + `new-venue.test.ts` + `create-game-ui.test.ts`; API unit + disposable bearer case; OpenAPI NativeBearer on four candidate ops |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL NATIVE64 source; UAT=NOT_TESTED; not READY/ACTIVE |

## N-01 · Compact bottom navigation large-text captions (#522)

| Field | Content |
| --- | --- |
| Authority | Astra compact-nav recommendation on accepted native `MainNavigation`; four WEB-parity labels |
| Entry | Shared bottom tab row on ordinary main routes |
| Trigger | Window width + horizontal safe-area + fontScale → equal-cell content width vs ~70×fontScale |
| Expected | Baseline equal `flex:1` cells; compact intrinsic `flexBasis:auto`/`grow`/`shrink` so «Сообщения» fits single-line at 360dp/font 1.3; min 48×64 tap; wrap only when larger font genuinely cannot fit; no ellipsis/font cap/rename; Messages spoken name includes meaningful unread count |
| Non-scope | Tab rename; redesign; fontScale disable; test-only geometry framework; PROD |
| Evidence | Mobile unit `compact-layout.test.ts` / nav source; source APK counter 25 |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — source layout contract; device/emulator proof still required |

## P-08 · Own profile nearest upcoming games op-07 (#522 PARTIAL) · NATIVE66 / upcoming66

| Field | Content |
| --- | --- |
| Authority | Accepted web `OwnUpcomingGames.tsx` + `players.css` op-07; native `own-upcoming-games.tsx` / `my-games.ts` selection helpers; Owner #522 NATIVE66 / OD-017 / ADDRESS1 |
| Entry | Authenticated non-editing `/profile` — bounded «Мои ближайшие игры» section (not full My Games / WebView / postgame host) |
| Trigger | Focus + matching actor/session → `runOwnUpcomingRefresh` (`refreshAll`) complete own/managed pages then required `loadGame`; explicit «Повторить» → same helper with `retryFailed` (re-read non-404 errors once after lists ready) |
| Expected | Nearest **two** `published` games with `startsAt > now`; managed «Организует» precedence + dedupe; confirmed participation dominant (web cancelled→confirmed→pending order) only when not managed; omit safe HTTP 404 game reads; other unavailable/network/invalid → retryable error; never empty from partial pages; focus return retires prior display until fresh refresh settles (no false-nearest / false-empty); prior ready game reads refreshed for current status/time; loading «Загружаем игры…» / error «Не удалось загрузить игры»+«Повторить» / empty «Ближайших подтверждённых игр пока нет»; kind badges С тренером/Обычная игра; cover via `gameCoverSources` when accepted; «Открыть игру» → `/games/[id]`; «Все мои игры →» → `/my-games`; action lease captured at render (`OwnUpcomingActionFence`) so blur/refocus/logout/account·session change reject stale presses; **no** apply/join/publish/message/commands |
| Accessibility | Named section; polite error; OutlineButton/TextButton min touch; flexible-width rows for small phones / enlarged text |
| Non-scope | Full My Games remount; new cache/coordinator framework; auth/session/API/contract changes; PROD; versionCode bump (release agent); Mode B READY claim |
| Evidence | Mobile unit `own-upcoming-games.test.ts` (selection + N66 retry/focus/lease/session behavior); wiring in `app/profile.tsx` / `own-upcoming-games.tsx` / `my-games.ts` |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL NATIVE66 ADDRESS1 source; UAT=NOT_TESTED; not READY/ACTIVE |

## C-01 · Native Help / About / legal documents (#522 PARTIAL) · NATIVE65

| Field | Content |
| --- | --- |
| Authority | Accepted web `ContentPages.tsx` / `/help` `/about` `/legal` / `/legal/{terms\|privacy\|rules}`; Owner #522 NATIVE65 / OD-017 |
| Entry | Guest or authenticated `/profile` «Помощь и документы»; authenticated settings panel same links; Help → About; legal index ↔ three known documents |
| Trigger | Ordinary native navigation only; no login, no profile dirty clear, no auth return mutation, no API write |
| Expected | Shared plain typed data `@gobadminton/contracts/public-content` (no React/Next/Node); web consumes same copy with ReadingFooter + ReleaseLink unchanged; native Page/Header/BackLink/Label/TextButton; unknown slug → clean reject; honest «Не опубликовано», absent support/operator; optional ordinary-browser DEV URL via existing `NATIVE_ORIGIN` (not PROD, not primary UI); **source/build sync only** — installed APK does not auto-refresh legal/help text |
| Accessibility | allowFontScaling Labels; Back + safe-area via Page; named headers/status; no WebView |
| Non-scope | Legal policy invention; consent checkbox; Store-ready; runtime content API/OTA; PROD; versionCode bump (release agent) |
| Evidence | Mobile unit `public-content.test.ts`; web `consumer-content-pages.test.tsx` shared-copy case |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL NATIVE65 source; UAT=NOT_TESTED; not READY/ACTIVE |

## R-28 · Native DM peer avatar/name → public profile + safe return (#522 PARTIAL) · NATIVE67

| Field | Content |
| --- | --- |
| Authority | Accepted web `DirectConversation` / `ConversationHeader` + `profile-return` / `PublicPlayerProfilePage`; Owner #522 NATIVE67 / OD-017 |
| Entry | Authenticated loaded `/messages/direct/[id]` (pending or accepted) with ready peer header |
| Trigger | Explicit tap of peer avatar/name; render-captured `mayOpenDmPeerProfile` (actor/session + viewGeneration + foregroundLifecycle) revalidated on press; profile Back «← К переписке» uses validated `returnTo` |
| Expected | Opens existing public `/players/[publicPlayerId]` (players detail authority — never private DM projection); return only canonical `/messages/direct/:conversationId` (no query/hash/external/game/invitation injection); ordinary catalog entry keeps «← Все игроки»; unavailable profile still offers safe return when `returnTo` valid; blur/refocus/background retire captured callback (no fresh permit at press); drafts and UNKNOWN retained across navigate/return; game-chat/invitation headers unchanged |
| Accessibility | Named «Профиль игрока: …» control; min 44dp; «← К переписке» / «← Все игроки»; existing BackLink/safe-area |
| Non-scope | New design/backend/API; Mode B READY claim; PROD; versionCode bump (release agent sets 67); device/OTA/iOS completion |
| Evidence | Mobile unit `profile-return.test.ts`; wiring `messages.tsx` / `messages-coordinator.ts` / `app/players/[publicPlayerId].tsx` / `profile-return.ts` |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL NATIVE67 source; UAT=NOT_TESTED; not READY/ACTIVE |

## P-09 · Own profile «Игроки рядом с вами» op-04 → existing `/players` (#522 PARTIAL) · NATIVE68

| Field | Content |
| --- | --- |
| Authority | Accepted web `ProfilePage.tsx` op-04 `own-radar-card` + `players.css`; Owner #522 NATIVE68 / OD-017 |
| Entry | Authenticated non-editing `/profile` via `OwnProfileCard` → `OwnPlayersNearYouEntry` (guest branch never mounts) |
| Trigger | Explicit «Открыть Radar» or «Перейти к игрокам →» only |
| Expected | Block present even when social-profile load fails/unavailable (outside social-only body; after Looking when profile ready, before visibility); same Russian copy as web; both CTAs `router.push('/players')` only; **no** auto Radar enable, consent, location permission, mutation, proximity fake, or extra API; existing players catalog/Radar remains authority; native Back / profile editor / settings unchanged |
| Accessibility | Named section; PrimaryButton + min-44dp secondary; existing tokens/`DiscoveryIcon`/card |
| Non-scope | New Radar UX; GPS/consent wiring; backend/auth; PROD; versionCode bump (release agent owns 68); Mode B READY claim |
| Evidence | Mobile unit `own-profile.test.ts` composition; wiring `own-profile.tsx` / `app/profile.tsx` |
| Status | **SOURCE_PENDING_FRESH_OWNING_QA_BINARY_DEVICE** — #522 PARTIAL NATIVE68 source; UAT=NOT_TESTED; not READY/ACTIVE |

## H-02 · Owner catalog entry/actions (#522) · source candidate 69

| Field | Content |
| --- | --- |
| Authority | Owner findings 2026-12-03; accepted mobile web PlayersDirectoryPage finder zone / GamesDiscoveryPage map action / PlayerBrowseDeck admission feedback |
| Entry | Completed ordinary icon/root entry → Games; historical auth returnPath alone cannot restore Swipe. Current pending login stays with Profile/callback; live unclaimed goal projects only its safe origin and remains claimed by PublicRoleReviewHost. Explicit native intents/deep routes keep their owners |
| Catalog actions | Players has one floating Swipe from initial scroll, with optional active Radar map in the same measured zone; Games has one floating «На карте» for every valid-city list state, including empty/filter-empty. Empty Games uses the accepted web outlined card and lime-soft arrow circle. Separate create action and existing map filters/bookmark/Back are retained. Both map entries use the same intrinsic-width white pill, lime map icon and safe-area width limit; their contextual accessibility labels stay distinct. The sibling main nav owns bottom safe-area; list padding reserves measured action height + clearance |
| Inputs | Keep city/name/area filtering; search controls use explicit readable placeholder color and compact persistent field identification, preserving native focus/clear/search behavior |
| Right action | Existing outgoing and mutual cards remain reachable for authorized withdrawal; new-only Finder eligibility parity remains unfinished. Button/right swipe shows checking, sending, unavailable or profile requirement; guest only opens login. Root coordinator alone reserves/sends the immutable command; no advance before outgoing receipt, mutual uses the existing pair sheet, refusal/UNKNOWN do not claim success. Explicit UNKNOWN retry keeps original body/key; no auto resend or tutorial action |
| Evidence / limits | Existing entry/auth mounted-event regressions plus catalog structure checks; no gesture recognizer change. **SOURCE_PENDING_QA_BINARY_DEVICE**. Owner photo build remains **UNBOUND**; native responder, keyboard, large-text and actual placement still require version-bound device checks |

## Explicit non-claims

- Candidate APK URL/SHA remain NULL until Root binds a future build — unit/export success is not UI PASS.
- Emulator success is not Xiaomi success; Owner Xiaomi FAIL stays separate.
- This scope does not close full native parity for the rest of #522.
- code14 is planned source `versionCode` only — new native modules require a fresh code14 binary; code13 cannot gain modules through OTA/export; no build/device/iOS/OTA acceptance claim.
- R-01 Discovery role-history and R-10 game-detail read are source-only PARTIAL; Discovery public authoring already ships in R-06 (not unfinished); device/binary acceptance is not claimed from source.

## R-11c · Native invite → create game → resume (#522 PARTIAL)

| Field | Content |
| --- | --- |
| Authority | Accepted web InvitationChooser → CreateGamePage continuation; existing native invitation authoring owner and managed game create/publish |
| Entry | Explicit «Создать новую игру» from an authorized invitation chooser. An ephemeral, actor/session-bound local continuation carries the selected peer, with no credential or proof in the route |
| Expected | A definite newly published game exposes «Пригласить выбранного игрока»; opening it shows the existing chooser restricted to that game. The user must explicitly send; existing managed-list, fresh game read, eligibility, safety and immutable packet checks remain in force. Cancel, Back, background, account/session change or another origin retire the continuation. A prior game cannot be substituted; no invitation, message or additional participation is sent on create, login, navigation or resume |
| Evidence / limits | Targeted continuation-owner regressions plus existing invitation and creation checks. **SOURCE_PENDING_QA_BINARY_DEVICE**. New-only Finder parity and #522 remain PARTIAL; no device/OTA/iOS claim |

## V-04 · Venue discussion reply photos (#522 PARTIAL)

Accepted web offers staged photos on replies. Native reply composers now use the existing rights, picker and staged-photo flow per parent; only explicit Send creates the reply with ready photo IDs. Actor, session, venue and parent remain bound to the reviewed packet; cancel or scope retirement never withdraws published or unresolved media. UNKNOWN retains the original packet for explicit reconciliation. Root comment photos and moderation remain unchanged. Source pending independent QA, CI, binary and device verification; #522 remains open.

## V-05 · Compact venue rating row (#522 PARTIAL)

The native rating group uses a 2 dp gap so five 48 dp minimum targets fit the observed 250 dp card content width. Each target remains a separate radio; selecting does not submit, and existing eligibility and explicit-submit checks remain. Wrapping stays available for larger content. Source checks cover the layout constraints; independent QA, a new binary and compact/large-font device rendering remain pending. Web comparison is source-based; no signed-in compact web capture is claimed.

## V-06 · Community photo viewer (#522 PARTIAL)

An explicit thumbnail press opens the selected community photo in a local viewer after the current comment-detail projection validates the exact revision and photo. Guest reads omit credentials; signed-in reads are actor/session-bound and never retry as guest. Selection, venue and actor changes retire prior detail; a changed or unavailable source clears media and credit until explicit refresh. Previous/next, close/back, live-origin focus and an explicit revalidated read-only publication card preserve the existing gallery and comment write ownership. Source pending independent QA, CI, binary and device verification; #522 remains open.

- Players name and area controls use a single visible placeholder with their existing accessible names and 48 dp minimum inputs; the city control is unchanged. Device and large-text verification remain pending.
- APK80 contains a temporary, source-pinned DEV-only RIGHT diagnostic switch. When the Android DEV manifest explicitly enables it, the focused browse surface may emit fixed categorical records through the existing native logging hook; no IDs, request contents, coordinates or profile text are recorded. The trace observes the existing gesture and request gates and does not change them. Hook availability and the Owner's reported RIGHT behavior remain NOT_TESTED/OPEN until the controlled fixture trace is captured.

## V-07 · Community photo refresh and compact viewer (#522 PARTIAL)

A confirmed same-actor, same-venue photo-bearing community publication refreshes the mounted gallery from its first page, retiring any older in-flight page. Confirmed photo-bearing edit or deletion also refreshes it; pending, refused and UNKNOWN operations do not. Viewer navigation uses compact accessible controls with 48 dp minimum targets; source and retry actions remain bounded. Source changes require independent QA and compact/large-font device verification; #522 remains open. The earlier device finding concerned inline creation; deletion was observed to refresh after returning.

## P-08 · Confirmed RIGHT card motion (#522 PARTIAL)

A qualified RIGHT holds the released card only after the current request is reserved. A confirmed outgoing receipt starts its exit, then the next card appears; refusal or an unknown outcome returns the card and retains the existing status and reconciliation rules. Reduced motion is respected. LEFT, explicit controls and request eligibility are unchanged. Independent QA and device verification remain pending; the Owner's separately reported intermittent RIGHT no-send remains open.

## C-09 · Selected create-game venue cover (#522 / #592 PARTIAL)

The selected venue card can display its existing public cover after an ordinary create entry or catalog selection. The public detail read is bound to the selected venue and city; a changed selection retires its previous response, and an unavailable or mismatched detail leaves the card without an image. This read does not change the draft, preview or publication state. Independent QA and device verification remain pending.
