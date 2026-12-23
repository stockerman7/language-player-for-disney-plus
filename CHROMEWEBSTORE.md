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
Turn Disney+ into a dedicated player for language study, language learning, and shadowing with dual custom subtitles, interactive English chunk lookup, an interactive side panel transcript, subtitle bookmarks, and 0.01-second AI auto-sync.

What's New (Recent Versions):

- v1.3.6: Fixed missing underlines after manual Alt(Option)+Hover lookups by promoting hidden filtered-out AI chunks to user-protected chunks, preserving user-promoted chunks during background AI batch merges, and promoting wildcard-cached words without redundant API calls; forwarded `Space` (play/pause) and hover modifiers (`Alt`/`Shift`/`Control`) from the focused Side Panel to the active Disney+ tab; improved hover pause reliability on direct `pointerover` entry, snapped multi-word chunk space-gap Alt(Option)+Hover to adjacent words, kept single-word popups open after releasing Alt/Option, and added `event.code` modifier checks for macOS/IME compatibility.

- v1.3.5: Fixed intermittent hover-pause vs. left-click 1-shot replay conflicts by unifying the subtitle click/hover hitbox across the entire cushion area, canceling pending hover timers on pointerdown, suppressing hover re-pauses during active 1-shot replay (while keeping Rhythm pulse visible), and serializing pause/resume bridge commands; fixed Side Panel subtitle list clicks while paused so the clicked row highlights immediately and lands safely inside the cue (`+0.06s` frame-safe offset) without losing sync on consecutive paused clicks.

- v1.3.4: Added Rhythm & Stress Visualization sub-tab inside Style (`Primary | Secondary | Rhythm`, hotkey `N`) with 3 playback modes (Always Pulse / Pulse on Repeat / Repeat Only), unified borderless mint highlight matching chunk hover (minus underline), zero-reflow micro-pulse, ±0.50s timing fine-offset (negative = earlier, positive = later) with VTT reading-tail cap, primary-subtitle pause linkage, fixed-height mode hints, and Reset to Defaults button; upgraded subtitle navigation with frame-accurate intra-buffer seeking (zero buffering spinner or 2-cue HLS keyframe snapback), `/` one-shot repeat & auto-pause at cue end, auto-releasing anchors, `event.repeat` throttling, and Side Panel hotkey forwarding; fixed multi-word chunk hover spacing notch.

Key Features:

- Dual & Bilingual Subtitles: Display two subtitle languages at once (combining any subtitle languages provided by Disney+) with independent size, color, font weight, shadow, background opacity, line wrap, and vertical position controls. Drag subtitles directly over the video to place them where you want.

- Interactive Chunk Mode & Hover Speech-Bubble Lookup: Automatically highlights key phrasal verbs, idioms, natural spoken expressions, vivid hyphenated compounds, and famous cultural references using a quota-friendly sliding window and a compact model-agnostic local cache (up to 150–200 episodes within 7.5MB, with a built-in offline fallback dictionary and multi-layer API quota guards). Customize displayed chunk categories anytime with 0ms real-time presets (All / Immersion / Core Only / Custom) without re-calling the API. Rewatching a cached episode prompts a quick modal to continue analyzing remaining lines, reuse saved chunks read-only, or re-analyze from scratch. Hovering near the subtitle pauses playback automatically and reveals a speech-bubble popup with concise English definitions and instant forced-English Google "means" and image lookup (with dedicated single-tab reuse). Hold Alt (Option on macOS) over any word—even inside a chunk—to inspect its contextual meaning and immediately promote standalone words, compounds, or separable phrasal verbs into persistent chunks; hold Shift + Hover to remove unwanted chunks; or hold Ctrl + Hover to clear a word/chunk's cache for fresh Alt(Option)+Hover re-analysis. (Note: Chunk analysis and the hover dictionary are designed for English primary subtitles, while the secondary subtitle supports all languages offered by Disney+.)

- Click-to-Replay One-Shot Subtitle Playback: In Chunk Mode, click any primary subtitle over the video to replay that exact line once and pause cleanly at the end.

- Bilingual UI (English & Korean): Automatically adapts the entire Side Panel, overlays, modals, tooltips, notices, and context menus to Chrome's UI language (`ko` for Korean, `en` default for English and all other locales).

- Interactive Side Panel Transcript: Follow the full episode subtitle list beside the video with 0.01-second timestamps, a 3-step text size slider, display-only chunk dotted underlines, live footer AI/local chunk stats toggle (`%` ↔ count), centered auto-scroll, soft edge fade, instant click-to-seek, and built-in text search (Cmd+F / Ctrl+F).

- Subtitle Bookmarks & Shadowing One-Shot Replay: Star useful sentences while watching (press B) and toggle Bookmark Filter (press V) to practice only saved lines. Clicking or stepping through bookmarked lines plays each sentence (including immediately consecutive bookmarked lines) once and pauses cleanly at the end—ideal for shadowing practice.

- Rhythm & Prosody Visualization (English Stress Beats): Enable the new Rhythm sub-tab under Style (or press N) to highlight stressed English words in sync with speech using a clean, borderless mint highlight unified with Chunk hover (no reflow, no extra permissions). Choose Always Pulse, Pulse on Repeat (`,`, `/`, `.`, or line click replay), or Repeat Only, fine-tune pulse intensity, unstressed opacity, highlight opacity, and ±0.50s timing offset (`-` earlier / `+` later), and reset defaults anytime.

- Subtitle-Level Navigation & Custom Hotkeys: Jump to previous, repeat, or next subtitles, toggle AI Chunk Mode (press C), toggle Rhythm Mode (press N), toggle subtitle visibility, nudge subtitle height, and fine-tune sync without interfering with Disney+ default controls. All in-player shortcuts work reliably across English and Korean keyboards and can be customized or disabled in the Hotkeys tab. Global extension shortcuts (Toggle Extension On/Off, Open/Close Side Panel, Run AI Auto-Sync) can also be freely customized anytime at `chrome://extensions/shortcuts`.

- Precision Manual & Optional AI Auto-Sync: Adjust timing in 0.10s or 0.01s increments, sync a line to the current moment in one click, or enable optional Gemini AI Auto-Sync using your own API key to align subtitles to speech automatically.

How to Use:

1. Open any movie or episode on Disney+.

2. Click the Language Player button at the top-right of the video (or press Alt+Shift+S) to open the Side Panel, or click the Chunk button right below it to toggle Chunk Mode.

3. Choose your primary and secondary subtitle languages in the Style tab and customize appearance or hotkeys anytime.

4. Optional: Enter your own Google Gemini API key(s) in the API tab (`AI Sync` / `AI Chunk`, with a direct link to Google AI Studio) to enable 0.01-second AI Auto-Sync and AI-powered chunk & contextual word lookup.

Privacy & Independence:

All settings, bookmarks, chunk cache, and your optional API keys stay locally on your device. No developer servers or analytics are used. Audio sampling or text chunk requests occur only when you explicitly enable those optional features with your own Google Gemini API key and are sent directly to Google's official Gemini API.

This extension is an independent tool and is not affiliated with, endorsed by, or sponsored by Disney+.

---

**상세 설명 (한국어 — `ko` 로캘)**
디즈니플러스(디즈니+) 시청 중 영어 공부와 외국어 언어 학습·쉐도잉을 돕는 이중 자막(통합 자막), 영어 청크 호버 사전, 자막 클릭 1회 재생, 사이드 패널 대본, 북마크 구간 반복, 0.01초 정밀 AI 자동 싱크 플레이어입니다.

최근 업데이트 내역:

- v1.3.6: 수동 `Alt(Option)+호버` 분석 완료 후 간헐적 밑줄 누락 해결(필터로 숨겨진 기존 AI 청크를 `source: 'user'`로 승격, 백그라운드 AI 배치 병합 시 사용자 청크 덮어쓰기 방지, 교차 문장 캐시 `*|단어` 적중 시 즉시 승격); 사이드 패널 포커스 상태에서도 `Space`(재생/일시정지) 및 `Alt`/`Shift`/`Control` 호버 수식키가 Disney+ 탭으로 정상 전달되도록 보강; `pointerover` 직접 진입 시 호버 일시 정지 보정, 다단어 청크 공백 위 `Opt` 인접 단어 자동 스냅, `Alt` 해제 후 단일 단어 말풍선 유지, macOS/IME 호환 `event.code` 판별 추가.

- v1.3.5: 자막 호버 일시 정지와 좌클릭 1회 반복 재생 간 충돌 전면 해결 — 호버 쿠션 포함 자막 전체 클릭 영역 통일, `pointerdown` 즉시 호버 타이머 차단, 1회 재생 중 호버 재일시정지·팝업 억제(리듬 펄스 유지) 및 `pause`/`resume` 명령 순서 보호; 일시 정지 상태에서 사이드 패널 자막 리스트 연속 클릭 시 하이라이트와 영상 자막이 누락되지 않도록 일시 정지 클럭 동기화 및 프레임 안전 보정(`+0.06s`)·즉시 하이라이트 반영.

- v1.3.4: `[스타일] > [리듬]` 서브 탭 추가(단축키 `N`) — 영어 강세·운율 시각화(항상 펄스 / 반복 시 펄스 / 반복 시만, 청크 호버와 통일된 무테 민트 강조, 리플로우 0px 미세 펄스, `±0.50s` 타이밍 미세 보정 및 VTT 끝 패딩 보정, 주 자막 가림·꺼짐 연동 일시 중지, 설명 영역 높이 고정, 기본값 초기화 버튼); 자막 단위 이동 정밀화 — 로컬 버퍼 내 프레임 단위 즉시 탐색(스피너·2칸 키프레임 밀림 제거), `/` 자막 반복 1회 재생 후 자동 일시 정지, 앵커 자동 해제·`event.repeat` 중복 방지·사이드 패널 포커스 단축키 전달 강화; 다단어 청크 호버 공백 미세 홈 수정.

주요 기능:

- 이중 자막(통합 자막) & 자유 스타일: Disney+가 제공하는 모든 언어를 주 자막과 보조 자막으로 자유롭게 조합해 동시에 띄우고 크기, 색상, 굵기, 그림자, 배경 투명도, 줄바꿈, 세로 위치를 각각 조절할 수 있습니다. 영상 위에서 자막을 직접 드래그해 배치할 수도 있습니다.

- 영어 청크 모드 & 말풍선 호버 사전: 2~3분 슬라이딩 윈도우 AI 분석(모델 무관 7.5MB 컴팩트 영구 캐시 최대 150~200편 · 내장 구동사 폴백 사전 · 다중 API 한도 누수 차단)으로 핵심 구동사, 관용구, 짧은 구어 표현·하이픈 복합어, 유명인, 고급 어휘·생소한 단어에 밑줄을 표시합니다. `[API] > [AI 청크]` 탭의 `청크 표시 필터`(전체 / 실전 몰입 / 핵심 숙어 / 사용자 지정)로 API 재호출 없이 0ms로 표시 유형을 자유롭게 조절할 수 있으며, 저장된 캐시가 있는 에피소드 재시청 시 확인 모달에서 `이어서 청크 분석` · `기존 청크 사용` · `다시 청크 분석`을 바로 선택할 수 있습니다. 자막 영역에 마우스를 올리면 영상이 자동 일시정지되고 말풍선 팝업으로 1줄 영문 뜻과 강제 영문 Google 뜻(`means`)·이미지 검색(전용 탭 1개 재사용)을 바로 열 수 있습니다. `Alt`(`Option`) + 호버로 단어·복합어·분리 구동사를 분석해 즉시 청크로 승격·저장하고, `Shift` + 호버로 청크를 즉시 제거하며, `Ctrl` + 호버로 선택 구간의 캐시를 비운 뒤 `Alt`(`Option`) + 호버로 재분석할 수 있습니다. (참고: AI 청크 분석 및 호버 사전은 영어 주 자막 기준으로 동작하며, 보조 자막은 Disney+가 제공하는 모든 언어로 조합할 수 있습니다.)

- 자막 클릭 1회 재생: 청크 모드에서 영상 위 주 자막을 좌클릭하면 해당 대사만 1회 재생한 뒤 끝에서 자동으로 멈춰 쉐도잉·리스닝 반복에 편리합니다.

- 다국어 UI 자동 전환(한국어 / 영어): 크롬 브라우저 언어 설정에 따라 사이드 패널, 재시청 모달, 토스트 알림, 툴팁, 우클릭 메뉴 전체가 한국어 또는 영어(기본)로 자동 전환됩니다.

- 실시간 사이드 패널 대본 & 검색: 영상 옆 사이드 패널에서 3단계 글자 크기 슬라이더, 청크 점선 밑줄, 하단 AI/로컬 청크 통계(`%` ↔ `개수` 전환), 정중앙 자동 스크롤과 상·하단 부드러운 블러 처리가 적용된 대본을 보며 클릭으로 즉시 이동하고, 검색(`Cmd+F` / `Ctrl+F`)으로 원하는 표현을 바로 찾을 수 있습니다.

- 자막 북마크 & 쉐도잉 1회 구간 재생: 시청 중 단축키(`B`)나 별표 버튼으로 중요한 표현을 북마크하고, 북마크 필터(`V`)로 모아 복습할 수 있습니다. 북마크 목록에서 대사를 클릭하거나 앞/뒤로 이동하면 바로 이어지는 연속 북마크 대사까지 1회 재생한 뒤 끝에서 자동으로 멈춥니다.

- 영어 리듬(강세·운율) 시각화: `[스타일] > [리듬]` 서브 탭(단축키 `N`)에서 추가 권한·레이아웃 흔들림 없이 발화 강세 단어를 청크 호버와 통일된 무테 민트 박스와 미세 펄스로 강조합니다. `항상 펄스` / `반복 시 펄스`(`,`, `/`, `.`, 클릭 1회 재생) / `반복 시만` 3가지 모드, 강도·비강세 투명도·박스 불투명도·`±0.50s` 타이밍 미세 보정(`-` 앞당김 / `+` 늦춤), `기본값으로 초기화` 버튼을 지원합니다.

- 자막 단위 탐색 & 한/영 무관 단축키: 이전/반복/다음 자막 이동, AI 청크 On/Off(`C`), 리듬 모드 On/Off(`N`), 자막 가리기, 높이 조절, 싱크 조절 단축키가 한/영 입력기 상태와 무관하게 동작하며 `[단축키]` 탭에서 모두 원하는 키로 바꿀 수 있습니다. 또한 **앱 활성화(ON/OFF), 설정 사이드 패널 열기/닫기, AI 자동 싱크 실행** 등 전역 단축키는 크롬 주소창의 **`chrome://extensions/shortcuts`** 에서 자유롭게 설정·변경할 수 있습니다.

- 수동 싱크 & 선택형 AI 자동 싱크: 0.10초/0.01초 단위 수동 보정은 물론, 본인의 Google Gemini API 키를 등록하면 음성 분석 기반 0.01초 정밀 AI 자동 싱크를 사용할 수 있습니다.

개인정보 및 안내:

모든 설정, 북마크, 청크 캐시, 선택 입력 API 키는 사용자 기기 내부에만 저장되며 개발자 서버나 추적 도구를 사용하지 않습니다. 본 확장 프로그램은 독립적으로 제작된 비공식 도구이며 Disney+와 제휴·승인 관계가 없습니다.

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

| Permission                                    | Type             | Justification (Copy directly into CWS Privacy tab)                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                                     | permissions      | Stores user subtitle styling preferences, custom keyboard shortcuts, per-episode subtitle bookmarks, cached AI sync offsets, per-episode compact cached chunk analysis (byte-budgeted LRU up to 200 episodes / 7.5MB max), optional Gemini API keys locally in `chrome.storage.local`, and a session-only search tab ID in `chrome.storage.session`. |
| `sidePanel`                                   | permissions      | Displays the interactive subtitle transcript, bookmark filter, style controls, hotkey editor, and AI Sync / Chunk API settings in Chrome's Side Panel scoped exclusively to Disney+ tabs.                                                                                                                                                            |
| `tabs`                                        | permissions      | Detects when the active tab is on `disneyplus.com` to automatically enable/disable the tab-scoped Side Panel, routes messages between the Side Panel and the active Disney+ playback tab, and opens or reuses a Google Search tab directly beside the active Disney+ tab when the user clicks a lookup button or context menu item.                  |
| `tabCapture`                                  | permissions      | Only when the user explicitly enables and triggers the optional AI Auto-Sync feature, captures an 8.5-second audio sample from the active Disney+ tab to align subtitle timestamps to spoken dialogue. Audio is never saved and capture stops immediately after analysis.                                                                            |
| `offscreen`                                   | permissions      | Hosts a temporary offscreen audio processing context required in Manifest V3 to read the 8.5-second `tabCapture` audio stream when the user runs optional AI Auto-Sync. Closed automatically as soon as capture finishes.                                                                                                                            |
| `contextMenus`                                | permissions      | Adds a single localized right-click context menu item ("Search Google Images for '%s'" / "Google 이미지에서 '%s' 검색") scoped strictly to Disney+ pages and the extension's Side Panel so learners can visually look up selected subtitle words.                                                                                                           |
| `https://*.disneyplus.com/*`                  | host_permissions | Injects the custom dual-subtitle overlay, interactive chunk hover popup, reads subtitle tracks for the side panel transcript, and connects subtitle-level playback/seek controls on Disney+ playback pages. Does not run on any other website.                                                                                                       |
| `https://generativelanguage.googleapis.com/*` | host_permissions | Sends temporary 8.5-second audio + nearby subtitle text (when user explicitly runs optional AI Auto-Sync) or sliding-window subtitle text / hovered word (when user explicitly enables optional Chunk Mode with their own API key) directly to Google's official Gemini API.                                                                         |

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
| 1.3.3 | 2026-12-19 | Serialized `registerContextMenus()` via promise chain and consumed `chrome.runtime.lastError` in callbacks (eliminating `Cannot create item with duplicate id dlp-google-image-search`); added `.catch(() => {})` on `chrome.sidePanel.setOptions()` in `toggleSidePanelForTab()` (keeping synchronous user gesture); added synchronous `aiSyncInFlight` mutex in `runAiAutoSync()` / `DLP_ANALYZE_AI_SYNC_CLIP`; wrapped async callbacks & `sendResponse` across `service-worker.js` (`safeSendResponse`, `initializeServiceWorker`), `content/index.js` (`DLP_REANALYZE_CURRENT_EPISODE`), and `offscreen.js` in `try/catch`; clarified English primary / all-language secondary subtitle scope in EN/KO store listing; synced GitHub Pages bilingual user guide (`docs/`) to `v1.3.3`. | Ready for Upload |
| 1.3.2 | 2026-12-17 | Eliminated Side Panel opening delay & `00:00` first-frame flash by activating the Subtitles tab at `t=0ms`, parallelizing startup IPC (`Promise.all`), snapping synchronously on `auto`, hiding initial unpositioned list frames (`.dlp-cue-list.is-initial-positioning`), and adding `ResizeObserver` + pending scroll recovery for zero-height init, same-index ticks, dialogue gaps (`primaryIndex === -1`), progressive HLS loading, and viewport resizes; renamed Chunk Display Filter category D to `Advanced Vocab · Uncommon Words` / `고급 어휘 · 생소한 단어`; expanded unit tests to 59/59. | Ready for Upload |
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
