# Chrome Web Store Listing — Language Player for Disney+

> Last Updated: 2026-12-23

## Store Listing

**Extension Name** [REQUIRED]
`Language Player for Disney+` (unified across `_locales/en` and `_locales/ko`)

**Short Description** [REQUIRED]
- English (`_locales/en`, 124 / 132 chars):
  `Dual subtitles, interactive chunk lookup, side panel transcript, bookmarks & AI sync for Disney+ language study & shadowing.`
- Korean (`_locales/ko`, 86 / 132 chars):
  `디즈니플러스(디즈니+) 이중 자막, 청크 호버 사전, 자막 클릭 1회 재생, 북마크·AI 싱크로 영어 공부와 쉐도잉을 돕는 언어 학습 플레이어입니다.`

**Detailed Description (English — `en` Locale)** [REQUIRED]
Turn Disney+ into a language-learning and shadowing player with dual subtitles, interactive English chunk lookup, a synced side panel transcript, bookmarks, rhythm beats, and optional AI auto-sync.

What's New:

- v1.3.7: Added automatic focus release after clicking Side Panel switches, buttons, checkboxes, dropdowns, and sliders so hotkeys work immediately without clicking empty space; reset AI Auto-Sync to OFF by default when moving to another episode; pinned the `Aa` subtitle text size slider beside Search so dynamic AI Sync / Retry buttons appear to its left.

- v1.3.6: Fixed missing underlines after Alt(Option)+Hover lookup, forwarded `Space` and hover modifiers (`Alt`/`Shift`/`Ctrl`) while the Side Panel is focused, and improved hover-to-word lookup reliability.

- v1.3.5: Fixed hover-pause vs. click-to-replay conflicts and ensured paused Side Panel subtitle clicks immediately highlight and sync to the selected line.

Key Features:

- Dual Subtitles & Free Styling: Show any two Disney+ subtitle languages together with independent size, color, shadow, background, line wrap, and drag-to-position controls.

- English Chunk Mode & Hover Lookup: Automatically highlights key phrasal verbs, idioms, spoken expressions, and cultural references (with offline dictionary fallback and local caching). Customize displayed categories anytime, and hover over a subtitle to pause and see concise English definitions plus instant Google "means"/image search. Use `Alt(Option)+Hover` to look up and save any word, `Shift+Hover` to remove, and `Ctrl+Hover` to clear & re-analyze. *(Chunk analysis is for English primary subtitles; secondary subtitles support all Disney+ languages.)*

- One-Click Replay & Rhythm Mode: Click a primary subtitle in Chunk Mode to replay that line once and auto-pause. Enable `Style > Rhythm` (hotkey `N`) to highlight stressed English words in sync with speech with adjustable timing offset.

- Synced Side Panel & Bookmarks: Follow the full transcript beside the video with timestamps, chunk underlines, adjustable text size, search (`Cmd+F` / `Ctrl+F`), and click-to-seek. Bookmark lines (`B`) and filter them (`V`) to practice saved sentences with one-shot replay.

- Hotkeys & Optional AI Sync: Customize IME-independent playback, chunk (`C`), rhythm (`N`), visibility, and sync shortcuts in the Hotkeys tab (global shortcuts at `chrome://extensions/shortcuts`). Fine-tune sync manually (`0.10s`/`0.01s`) or use your own Gemini API key for AI Auto-Sync.

How to Use:

1. Open any title on Disney+.

2. Click the top-right Language Player button (or press `Alt+Shift+S`) to open the Side Panel, or the Chunk button right below it to toggle Chunk Mode.

3. Pick your languages in `Style` and customize shortcuts in `Hotkeys`.

4. *(Optional)* Add your own Google Gemini API key in `API` (`AI Sync` / `AI Chunk`) for AI Auto-Sync and contextual chunk lookup.

Privacy & Independence:

All settings, bookmarks, caches, and optional API keys stay locally on your device—no developer servers or tracking. API requests go directly to Google's Gemini API only when you explicitly enable those features. This extension is an independent tool and is not affiliated with Disney+.

---

**상세 설명 (한국어 — `ko` 로캘)**
디즈니플러스(디즈니+) 시청 중 영어 공부와 쉐도잉을 돕는 이중 자막, 영어 청크 호버 사전, 사이드 패널 대본, 북마크 구간 반복, 영어 리듬 시각화, 선택형 AI 자동 싱크 플레이어입니다.

최근 업데이트:

- v1.3.7: 사이드 패널의 스위치·버튼·체크박스·드롭다운·슬라이더를 마우스로 조작한 직후 포커스를 자동 해제해 여백 클릭 없이 단축키가 바로 동작하도록 개선, 다음 에피소드 이동 시 AI 싱크 기본 OFF 초기화, 자막 탭 `Aa` 글자 크기 슬라이더를 검색 버튼 옆으로 고정(동적 AI 싱크·재시도 버튼은 좌측 배치).

- v1.3.6: `Alt(Option)+호버` 분석 후 밑줄 누락 수정, 사이드 패널 포커스 상태 `Space`·호버 수식키(`Alt`/`Shift`/`Ctrl`) 전달, 개별 단어 호버 안정성 개선.

- v1.3.5: 자막 호버 일시 정지와 좌클릭 1회 재생 간 충돌 해결 및 일시 정지 상태 자막 리스트 클릭 시 즉시 하이라이트·이동 동기화.

주요 기능:

- 이중 자막 & 자유 스타일: Disney+가 제공하는 모든 언어를 주/보조 자막으로 조합해 띄우고 크기·색상·배경·줄바꿈·위치를 영상 위 드래그와 함께 자유롭게 조절할 수 있습니다.

- 영어 청크 모드 & 호버 사전: 핵심 구동사·관용구·구어 표현·유명인에 밑줄을 표시합니다(로컬 캐시·오프라인 사전 지원). 카테고리 표시 필터를 바로 바꿀 수 있고, 자막에 마우스를 올리면 자동 일시정지되며 영문 뜻과 Google 뜻/이미지 검색 팝업이 열립니다. `Alt(Option)+호버` 추가, `Shift+호버` 제거, `Ctrl+호버` 캐시 비우기를 지원합니다. *(청크·사전은 영어 주 자막 전용, 보조 자막은 전 언어 지원)*

- 1회 클릭 재생 & 리듬 모드: 청크 모드에서 영상 위 주 자막을 클릭하면 해당 대사만 1회 재생 후 자동 정지합니다. `[스타일] > [리듬]`(단축키 `N`)으로 발화 강세 단어를 미세 펄스로 강조하고 타이밍 오프셋을 조절할 수 있습니다.

- 실시간 사이드 패널 & 북마크: 영상 옆 대본에서 글자 크기 조절, 청크 밑줄, 검색(`Cmd+F` / `Ctrl+F`), 클릭 이동을 지원합니다. 중요한 문장을 북마크(`B`)하고 필터(`V`)로 모아 1회 재생으로 복습할 수 있습니다.

- 단축키 & 선택형 AI 싱크: 한/영 무관 자막 탐색, 청크(`C`), 리듬(`N`), 자막 가리기, 싱크 단축키를 `[단축키]` 탭에서 설정할 수 있으며, 전역 단축키는 `chrome://extensions/shortcuts`에서 변경 가능합니다. `0.10s`/`0.01s` 수동 싱크 및 본인 Gemini API 키 기반 AI 자동 싱크를 지원합니다.

사용 방법:

1. Disney+에서 영상을 재생합니다.

2. 우측 상단 Language Player 버튼(또는 `Alt+Shift+S`)으로 사이드 패널을 열고, 바로 아래 버튼으로 청크 모드를 켜거나 끕니다.

3. `[스타일]`에서 주/보조 자막을 고르고, 필요 시 `[단축키]`에서 키를 바꿉니다.

4. *(선택)* `[API]` 탭에 본인 Google Gemini API 키를 입력하면 AI 자동 싱크와 문맥 청크·단어 조회를 사용할 수 있습니다.

개인정보 및 안내:

모든 설정·북마크·캐시·API 키는 기기 내부에만 저장되며 개발자 서버나 추적을 사용하지 않습니다. API 요청은 사용자가 직접 기능을 켠 경우에만 Google 공식 Gemini API로 전송됩니다. 본 확장 프로그램은 Disney+와 무관한 독립 비공식 도구입니다.

**Category** [REQUIRED]
Education (or Productivity — pick `Education` / `교육` if available, otherwise `Productivity` / `생산성`)

**Single Purpose** [REQUIRED]
Provides dual custom subtitles, interactive English chunk hover lookup and one-shot replay, an interactive subtitle side panel with bookmarks, and optional audio-based subtitle sync for language learning on Disney+.

**Primary Language** [REQUIRED]
Korean (한국어) — English listing also provided above (add both locales in CWS dashboard if desired)

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 | ✅ Ready | `store-assets/slide-1-dual-subtitles.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 | ✅ Ready | `store-assets/slide-2-chunk-hover.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 | ✅ Ready | `store-assets/slide-3-bookmarks-replay.png` |
| Screenshot 4 [RECOMMENDED] | 1280×800 | ✅ Ready | `store-assets/slide-4-ai-sync-hotkeys.png` |
| Screenshot 5 [RECOMMENDED] | 1280×800 | ✅ Ready | `store-assets/slide-5-sliding-window-ui.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 | ✅ Ready | `store-assets/promo-tile-A-brand-hero.png` (alt: `promo-tile-B-ui-preview.png`) |

---

## Permissions Justification

> **Status Guide (`v1.3.7`)**: No permissions or justification texts changed in `v1.3.7` (no CWS Privacy tab update needed). When a permission or justification text changes in a future release, mark its Status as `Updated (vX.Y.Z)`.

| Permission                                    | Type             | Status                  | Justification (Copy directly into CWS Privacy tab)                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | ---------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                                     | permissions      | Unchanged (since v1.2.1) | Stores user subtitle styling preferences, custom keyboard shortcuts, per-episode subtitle bookmarks, cached AI sync offsets, per-episode compact cached chunk analysis (byte-budgeted LRU up to 200 episodes / 7.5MB max), optional Gemini API keys locally in `chrome.storage.local`, and a session-only search tab ID in `chrome.storage.session`. |
| `sidePanel`                                   | permissions      | Unchanged (since v1.1.0) | Displays the interactive subtitle transcript, bookmark filter, style controls, hotkey editor, and AI Sync / Chunk API settings in Chrome's Side Panel scoped exclusively to Disney+ tabs.                                                                                                                                                            |
| `tabs`                                        | permissions      | Unchanged (since v1.1.0) | Detects when the active tab is on `disneyplus.com` to automatically enable/disable the tab-scoped Side Panel, routes messages between the Side Panel and the active Disney+ playback tab, and opens or reuses a Google Search tab directly beside the active Disney+ tab when the user clicks a lookup button or context menu item.                  |
| `tabCapture`                                  | permissions      | Unchanged (since v1.0.0) | Only when the user explicitly enables and triggers the optional AI Auto-Sync feature, captures an 8.5-second audio sample from the active Disney+ tab to align subtitle timestamps to spoken dialogue. Audio is never saved and capture stops immediately after analysis.                                                                            |
| `offscreen`                                   | permissions      | Unchanged (since v1.0.0) | Hosts a temporary offscreen audio processing context required in Manifest V3 to read the 8.5-second `tabCapture` audio stream when the user runs optional AI Auto-Sync. Closed automatically as soon as capture finishes.                                                                                                                            |
| `contextMenus`                                | permissions      | Unchanged (since v1.2.0) | Adds a single localized right-click context menu item ("Search Google Images for '%s'" / "Google 이미지에서 '%s' 검색") scoped strictly to Disney+ pages and the extension's Side Panel so learners can visually look up selected subtitle words.                                                                                                           |
| `https://*.disneyplus.com/*`                  | host_permissions | Unchanged (since v1.1.0) | Injects the custom dual-subtitle overlay, interactive chunk hover popup, reads subtitle tracks for the side panel transcript, and connects subtitle-level playback/seek controls on Disney+ playback pages. Does not run on any other website.                                                                                                       |
| `https://generativelanguage.googleapis.com/*` | host_permissions | Unchanged (since v1.1.0) | Sends temporary 8.5-second audio + nearby subtitle text (when user explicitly runs optional AI Auto-Sync) or sliding-window subtitle text / hovered word (when user explicitly enables optional Chunk Mode with their own API key) directly to Google's official Gemini API.                                                                         |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes (only optional user-triggered AI Auto-Sync or Chunk Mode with user's own API key transmits temporary audio or subtitle text directly to Google Gemini API; all other data stays local)

| Data Type                    | Collected?                                                                                                  | Transmitted Off-Device?                                                                                                  | Purpose                                                                          | Shared with Third Parties?                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Personally identifiable info | No                                                                                                          | No                                                                                                                       | —                                                                                | No                                                                                   |
| Health info                  | No                                                                                                          | No                                                                                                                       | —                                                                                | No                                                                                   |
| Financial info               | No                                                                                                          | No                                                                                                                       | —                                                                                | No                                                                                   |
| Authentication info          | No (user's own Gemini API keys are stored locally only and sent only to Google Gemini API as auth header)   | Only to `generativelanguage.googleapis.com` when user enables AI Auto-Sync or Chunk Mode                                 | Authenticate user's optional Gemini API call                                     | No                                                                                   |
| Personal communications      | No                                                                                                          | No                                                                                                                       | —                                                                                | No                                                                                   |
| Location                     | No                                                                                                          | No                                                                                                                       | —                                                                                | No                                                                                   |
| Web history                  | No                                                                                                          | No                                                                                                                       | —                                                                                | No                                                                                   |
| User activity                | No                                                                                                          | No                                                                                                                       | —                                                                                | No                                                                                   |
| Website content              | Yes (temporarily when optional AI Auto-Sync or Chunk Mode with API key is enabled)                          | Temporary 8.5s tab audio or subtitle lines / hovered word sent directly to Google Gemini API on explicit user action     | Compute 0.01s subtitle timing offset or extract English learning chunks/meanings | Sent directly to Google Gemini API only; no developer server, no other third parties |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
`https://github.com/stockerman7/language-player-for-disney-plus/blob/main/PRIVACY.md`

*(Note: Ensure the GitHub repository is **Public** so the Chrome Web Store review team can open the URL without logging in!)*

---

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]
stockerman7

**Contact Email** [REQUIRED]
stockerman7@gmail.com

**Support URL / Email** [RECOMMENDED]
https://github.com/stockerman7/language-player-for-disney-plus/issues

**Homepage URL** [RECOMMENDED]
https://github.com/stockerman7/language-player-for-disney-plus

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.3.7 | 2026-12-25 | Added delegated Side Panel pointer auto-blur (`src/sidepanel/focus-guard.js`) for buttons, switches, segmented controls, checkboxes (including `<label>`-forwarded clicks), `<select>` dropdowns (`change`), and range sliders (`pointerup`/`change`) so hotkeys work immediately without clicking empty space while preserving keyboard navigation (`Tab`/`Enter`/`←`/`→`) and text inputs; scoped AI Auto-Sync ON state to the active episode (`enabledEpisodeKey`, `shouldResetAiSyncForEpisode`) so AI Sync resets to OFF by default on next episode or non-playback routes, stopping active session audio streams and removing cross-episode auto-run triggers (existing per-episode cached offsets remain reusable on toggle ON); moved the dynamic AI Sync / Retry button left of the `Aa` text size slider in `[Subtitles]` so `Aa` stays pinned beside Search & Bookmark buttons; expanded unit tests to 75/75. | Ready for Upload |
| 1.3.6 | 2026-12-23 | Fixed missing underlines after manual `Alt(Option)+Hover` lookups by promoting hidden filtered-out AI chunks in-place to `source: 'user'`, preserving user-promoted chunks during background AI batch merges, and promoting wildcard-cached (`*\|word`) entries without redundant API calls; removed duplicate `_clearChunkCacheItem` method; forwarded `Space` (play/pause) and pure hover modifiers (`Alt`/`Shift`/`Control`) from the focused Side Panel to the active Disney+ tab (`DLP_TOGGLE_PLAY`, `DLP_HOVER_MODIFIER`); added direct `pointerover` hover-zone fallback, multi-word chunk space-gap snapping to adjacent words on `Alt(Option)+Hover`, persistent single-word popup after `Alt` release, dwell-timer cancellation on popup entry, and `event.code` modifier checks for macOS/IME compatibility; expanded unit tests to 73/73. | Published |
| 1.3.5 | 2026-12-20 | Fixed intermittent hover-pause vs. left-click 1-shot replay conflicts by unifying click/hover hitbox across `layerEl` (including `::after` cushion), canceling pending hover timers on `pointerdown`, suppressing hover re-pauses during active 1-shot replay (while keeping Rhythm pulse visible), and serializing `pause`/`resume` bridge commands (`playbackControlSeq`); fixed Side Panel subtitle list clicks while paused with `+0.06s` frame-safe offset, optimistic highlight sync, `pendingDirectSeek` retention while paused, and `> 0.02s` `stationaryPause` sensitivity; expanded unit tests to 71/71. | Published |
| 1.3.4 | 2026-12-20 | Added `[Style] > [Rhythm]` sub-tab (hotkey `N`) with 3 modes (`Always Pulse` / `Pulse on Repeat` / `Repeat Only`), unified borderless mint highlight matching chunk hover (minus underline), zero-reflow micro-pulse, `±0.50s` timing fine-offset (negative = earlier, positive = later) with VTT reading-tail cap, primary-subtitle pause linkage, fixed-height mode hints, and Reset to Defaults button; upgraded subtitle navigation with frame-accurate intra-buffer seeking, `/` one-shot repeat & auto-pause at cue end, auto-releasing anchors, `event.repeat` throttling, and Side Panel hotkey forwarding; fixed multi-word chunk hover spacing notch; expanded `_locales` to 363/363 keys and unit tests to 70/70. | Published |
| 1.3.3 | 2026-12-19 | Serialized `registerContextMenus()` via promise chain and consumed `chrome.runtime.lastError` in callbacks (eliminating `Cannot create item with duplicate id dlp-google-image-search`); added `.catch(() => {})` on `chrome.sidePanel.setOptions()` in `toggleSidePanelForTab()` (keeping synchronous user gesture); added synchronous `aiSyncInFlight` mutex in `runAiAutoSync()` / `DLP_ANALYZE_AI_SYNC_CLIP`; wrapped async callbacks & `sendResponse` across `service-worker.js` (`safeSendResponse`, `initializeServiceWorker`), `content/index.js` (`DLP_REANALYZE_CURRENT_EPISODE`), and `offscreen.js` in `try/catch`; clarified English primary / all-language secondary subtitle scope in EN/KO store listing; synced GitHub Pages bilingual user guide (`docs/`) to `v1.3.3`. | Published |
| 1.3.2 | 2026-12-17 | Eliminated Side Panel opening delay & `00:00` first-frame flash by activating the Subtitles tab at `t=0ms`, parallelizing startup IPC (`Promise.all`), snapping synchronously on `auto`, hiding initial unpositioned list frames (`.dlp-cue-list.is-initial-positioning`), and adding `ResizeObserver` + pending scroll recovery for zero-height init, same-index ticks, dialogue gaps (`primaryIndex === -1`), progressive HLS loading, and viewport resizes; renamed Chunk Display Filter category D to `Advanced Vocab · Uncommon Words` / `고급 어휘 · 생소한 단어`; expanded unit tests to 59/59. | Published |
| 1.3.1 | 2026-12-14 | Made `cue.id` sync-invariant (`baseStart\|baseEnd\|text`) with automatic legacy shifted-ID cache migration (`reconcileShiftedChunkCache`) so toggling AI Auto-Sync or adjusting manual sync preserves 100% of cached chunk analysis with zero API re-calls; eliminated Side Panel `[Subtitles]` chunk underline delay during progressive HLS subtitle loading (`_lastPushedChunkCueSig` + `chunkHighlights` object-reference detection); fixed Side Panel red original timeline (`.dlp-cue-time-orig`) inversion on 2-tick AI Sync ON/OFF transitions under sync-invariant IDs; synced `[API]` sub-tab status dots 1:1 with the top header `AI Sync` / `AI Chunk` ON/OFF switches; moved the `List options / Show secondary` toggle bar below the toolbar divider into the unified dismissible status stack (persistent until `×` is clicked); refined Chunk Display Filter badge/accordion styling (borderless mint/amber preset badge, mint count, bordered filter list box); expanded unit tests to 58/58. | Published |
| 1.3.0 | 2026-12-13 | Added 0ms real-time Chunk Display Filter (`[API] > [AI Chunk]` card above tips: `All` / `Immersion` default / `Core Only` presets + collapsible 4-category toggles, AI 1-time tagging, user-added chunk protection, backward-compatible 7.5MB compact cache); added `Ctrl+Hover` targeted chunk & word-cache clear for fresh `Alt(Option)+Hover` re-analysis; added `KeyC` (`C`) AI Chunk Mode toggle hotkey; added 3-step Side Panel subtitle list text size slider (`Aa`, `12/13/14.5px`); upgraded `Alt(Option)+Hover` promotion for inflected compounds (`Tape measures` -> `tape measure`) and separable phrasal verbs (`took the tiara off` -> `take off`), prevented comma-list chunk merging, included colloquial hyphenated compounds (`frowny-face`), and made multi-word hover highlights seamless without inner corner gaps; fixed rewatch modal post-close pause lock & backdrop pointer-events, fixed subtitle-hide while hovering leaving bottom controls visible, prevented floating Chunk/Settings triggers from stealing Spacebar focus, and added automatic video focus recovery on Side Panel open/close; polished bookmark empty-state & rewatch modal copy, added `chrome://extensions/shortcuts` guide to store listing, expanded `_locales` to 337/337 keys and unit tests to 56/56. | Published |
| 1.2.1 | 2026-12-09 | Added Side Panel display-only chunk dotted underlines (incremental `chunkRevision` updates with search highlight coexistence) and borderless footer AI/local chunk stats toggle (`%` ↔ count, `localStorage`-persisted) with connection-text ellipsis; upgraded persistent chunk cache to a compact model-agnostic 7.5MB byte-budgeted LRU (~150–200 episodes without extra permissions) using a stable language track key independent of Disney+'s rotating signed CDN URLs (with automatic legacy cache migration); added Shadow DOM rewatch cached-chunk confirmation mini-modal (`Continue Chunk Analysis` / `Use Existing Chunks` / `Re-analyze Chunks` + "Don't ask again" + `[API] > [AI Chunk]` hint, `ready` + 400ms settle, `document` capture `play` pause guard); added true read-only cache mode (`autoPreprocess` OFF) and 3-action controls (`Continue`, `Re-analyze`, `Reset All`) in `[API] > [AI Chunk]`; suppressed pre-hydration/prompt-wait overlay fallback flashes; expanded `_locales` to 314/314 keys and unit tests to 53/53. | Published |
| 1.2.0 | 2026-12-08 | Full `chrome.i18n` localization (auto-switching English default ↔ Korean `ko` across Side Panel, overlays, notices, toasts, errors, model descriptions, and context menu — 295 keys with 1:1 parity); `Alt`/`Option`+Hover immediate chunk promotion & `Shift`+Hover immediate chunk removal with persistent cache updates; 6 API quota/leak guards (non-English track block, `503` single-retry + 60s cooldown, AI Sync single fallback, seeking/hidden-tab guard, `Opt`+Hover negative cache & SW `AbortController`, `tabs.onRemoved` cleanup); removed deprecated `gemini-2.5-flash-lite` (auto-migrates to `gemini-3.5-flash-lite`); transient chunk notices with auto-dismiss & 2-min cooldown; Side Panel scrollbar width lock, symmetric cue-list padding, `Get API Key` quick links, and unified `AI Sync` / `AI Chunk` labels. | Published |
| 1.1.0 | 2026-12-07 | Added Interactive English Chunk Mode: top-right floating Chunk button & Side Panel header switch, 2-way `[API]` (`AI Sync` \| `Chunk`) sub-tabs with independent key/model/cache reset, quota-friendly 2–3 min sliding-window Gemini chunk analysis with per-episode LRU persistent cache & offline phrasal-verb fallback dictionary, expanded hover auto-pause zone, speech-bubble multi-tier English lookup popup with dedicated search tab reuse, `Alt`/`Option`+Hover contextual single-word & inside-chunk word meaning lookup, left-click 1-shot subtitle replay (`cue.end - 0.025s`), unified dismissible notification stack, centered active-cue scroll with soft top/bottom blur/fade, and updated repository links (`language-player-for-disney-plus`). | Published |
| 1.0.3 | 2026-12-07 | Added `_locales/en` & `_locales/ko` localized summaries for Chrome Web Store search discovery (`study`, `shadowing`, `디즈니플러스`, `언어 학습`, `영어 공부`, `이중 자막`), unified `Language Player for Disney+` extension title across locales, and filtered forced narrative subtitle tracks (`--forced--`) from the language dropdown when full tracks exist. | Published |
| 1.0.2 | 2026-12-06 | Fixed top-right settings trigger position drift and 200ms snap lag during Side Panel open/close using 60fps ResizeObserver-backed 500ms settle tracking and 2-frame lock stability (0% idle CPU). | Published |
| 1.0.1 | 2026-12-05 | Style tab 2-way Primary/Secondary sub-tabs with live status dots, uniform card size & refined option spacing, compact footer subtitle-hidden badge, and single-line hotkey recording prompt for narrow side panels. | Published |
| 1.0.0 | 2026-12-03 | Initial Chrome Web Store submission: dual custom subtitles, side panel transcript & search, per-episode bookmarks with contiguous one-shot replay and bookmark-only navigation, 14 IME-independent hotkeys, manual & optional Gemini AI 0.01s auto-sync. | Published |

---

## Review Notes

### Known Issues / Limitations
- Reviewers testing on Disney+ require an active Disney+ subscription to play video; provide clear screenshots showing dual subtitles + side panel + chunk hover lookup + bookmark replay so reviewers can verify functionality quickly.
- Both AI Auto-Sync and AI Chunk Analysis are completely optional (OFF by default) and require the user's own Gemini API key. Chunk Mode also works offline with its built-in English phrasal-verb/idiom dictionary when no API key is entered.
