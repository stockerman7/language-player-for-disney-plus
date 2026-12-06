# Chrome Web Store Listing — Language Player for Disney+

> Last Updated: 2026-12-06

## Store Listing

**Extension Name** [REQUIRED]
Language Player for Disney+

**Short Description** [REQUIRED]
Dual custom subtitles, side panel cue list, bookmarks, one-shot clip replay, and AI auto-sync for Disney+ language learning.

*(124 / 132 characters — matches `manifest.json` exactly)*

**Detailed Description (English — Primary)** [REQUIRED]
Turn Disney+ into a dedicated language-learning player with dual custom subtitles, an interactive side panel transcript, subtitle bookmarks, and 0.01-second AI auto-sync.

Key Features:
- Dual Custom Subtitles: Display two subtitle languages at once with independent size, color, font weight, shadow, background opacity, line wrap, and vertical position controls. Drag subtitles directly over the video to place them where you want.
- Interactive Side Panel Transcript: Follow the full episode subtitle list beside the video with 0.01-second timestamps, instant click-to-seek, and built-in text search (Cmd+F / Ctrl+F).
- Subtitle Bookmarks & One-Shot Clip Replay: Star important lines while watching (or press B) and filter to review only bookmarked lines (press V). Clicking or stepping through bookmarked lines automatically plays each line (and immediately consecutive bookmarked lines) once and pauses cleanly at the end.
- Subtitle-Level Navigation & Custom Hotkeys: Jump to previous, repeat, or next subtitles, toggle subtitle visibility, nudge subtitle height, and fine-tune sync without interfering with Disney+ default controls. All shortcuts work reliably across English and Korean keyboards and can be customized or disabled.
- Precision Manual & Optional AI Auto-Sync: Adjust timing in 0.10s or 0.01s increments, sync a line to the current moment in one click, or enable optional Gemini AI Auto-Sync using your own API key to align subtitles to speech automatically.
- Right-Click Image Lookup: Select any word or phrase in subtitles or the side panel and open Google Image Search right next to your Disney+ tab.

How to Use:
1. Open any movie or episode on Disney+.
2. Click the Language Player button at the top-right of the video (or press Alt+Shift+S) to open the Side Panel.
3. Choose your primary and secondary subtitle languages in the Style tab and customize appearance or hotkeys anytime.
4. Optional: Enter your own Google Gemini API key in the API tab to enable 0.01-second AI Auto-Sync.

Privacy & Independence:
All settings, bookmarks, and your optional API key stay locally on your device. No developer servers or analytics are used. Audio sampling occurs only when you explicitly run AI Auto-Sync and is sent directly to Google's official Gemini API.
This extension is an independent tool and is not affiliated with, endorsed by, or sponsored by Disney+.

Support:
Questions or bug reports: https://github.com/stockerman7/my-disney-language-player/issues or stockerman7@gmail.com

---

**상세 설명 (한국어 로캘 추가 시 사용 가능)**
Disney+ 시청 중 외국어 학습을 돕는 이중 커스텀 자막, 사이드 패널 자막 목록, 자막 북마크 구간 재생, 0.01초 정밀 AI 자동 싱크 플레이어입니다.

주요 기능:
- 이중 커스텀 자막: 주 자막과 보조 자막을 동시에 표시하며 크기, 색상, 굵기, 그림자, 배경 투명도, 줄바꿈, 세로 위치를 각각 자유롭게 설정할 수 있습니다. 영상 위에서 자막을 직접 드래그해 배치할 수도 있습니다.
- 실시간 사이드 패널 자막 목록: 영상 옆 사이드 패널에서 전체 대사를 0.01초 타임스탬프와 함께 확인하고, 클릭으로 즉시 이동하거나 검색(Cmd+F / Ctrl+F)할 수 있습니다.
- 자막 북마크 & 구간 1회 재생: 시청 중 단축키(B) 또는 별표 아이콘으로 원하는 대사를 북마크하고, 북마크 필터(V)에서 해당 대사만 모아 복습할 수 있습니다. 북마크 필터에서 대사를 선택하거나 이동하면 이어지는 북마크 구간을 1회 재생한 뒤 끝에서 자동으로 멈춥니다.
- 자막 단위 탐색 & 한/영 무관 단축키: 이전/반복/다음 자막 이동, 자막 가리기, 높이 조절, 싱크 조절 단축키가 한/영 입력기 상태와 무관하게 동작하며 모두 원하는 키로 변경할 수 있습니다.
- 수동 싱크 & 선택형 AI 자동 싱크: 0.10초/0.01초 단위 수동 보정은 물론, 본인의 Google Gemini API 키를 등록하면 오디오 분석 기반 0.01초 정밀 AI 자동 싱크를 사용할 수 있습니다.
- 우클릭 이미지 검색: 자막이나 사이드 패널에서 단어를 드래그해 우클릭하면 현재 탭 바로 옆에서 Google 이미지 검색으로 뜻을 시각적으로 확인할 수 있습니다.

개인정보 및 안내:
모든 설정, 북마크, 선택 입력 API 키는 사용자 기기 내부에만 저장되며 개발자 서버나 추적 도구를 사용하지 않습니다. 본 확장 프로그램은 독립적으로 제작된 비공식 도구이며 Disney+와 제휴·승인 관계가 없습니다.

**Category** [REQUIRED]
Education (or Productivity — pick `Education` / `교육` if available, otherwise `Productivity` / `생산성`)

**Single Purpose** [REQUIRED]
Provides dual custom subtitles, an interactive subtitle side panel with bookmarks, and optional audio-based subtitle sync for language learning on Disney+.

**Primary Language** [REQUIRED]
Korean (한국어) — English listing also provided above (add both locales in CWS dashboard if desired)

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 | ⬜ Capture on Disney+ | Dual subtitles + Side Panel `[자막]` tab |
| Screenshot 2 [RECOMMENDED] | 1280×800 | ⬜ Capture on Disney+ | Bookmark filter ON + contiguous starred cues |
| Screenshot 3 [RECOMMENDED] | 1280×800 | ⬜ Capture on Disney+ | `[스타일]` or `[단축키]` customization tab |
| Screenshot 4 | 1280×800 | ⬜ Optional | `[API]` AI Auto-Sync tab |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Optional | Clean dark teal card with icon & title |

### Screenshot Notes
- Capture at `1280×800` (exact 16:10) with Disney+ video + Side Panel visible side-by-side.
- Blur or use neutral/non-spoiler frames if preferred; keep the dual custom subtitles and Side Panel UI clearly legible.

---

## Permissions Justification

| Permission                                    | Type             | Justification (Copy directly into CWS Privacy tab)                                                                                                                                                                                                                                  |
| --------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                                     | permissions      | Stores user subtitle styling preferences, custom keyboard shortcuts, per-episode subtitle bookmarks, cached AI sync offsets, and the user's optional Gemini API key locally in `chrome.storage.local`.                                                                              |
| `sidePanel`                                   | permissions      | Displays the interactive subtitle transcript, bookmark filter, style controls, hotkey editor, and AI sync settings in Chrome's Side Panel scoped exclusively to Disney+ tabs.                                                                                                       |
| `tabs`                                        | permissions      | Detects when the active tab is on `disneyplus.com` to automatically enable/disable the tab-scoped Side Panel, routes messages between the Side Panel and the active Disney+ playback tab, and opens the right-click Google Image Search tab directly beside the active Disney+ tab. |
| `tabCapture`                                  | permissions      | Only when the user explicitly enables and triggers the optional AI Auto-Sync feature, captures an 8.5-second audio sample from the active Disney+ tab to align subtitle timestamps to spoken dialogue. Audio is never saved and capture stops immediately after analysis.           |
| `offscreen`                                   | permissions      | Hosts a temporary offscreen audio processing context required in Manifest V3 to read the 8.5-second `tabCapture` audio stream when the user runs optional AI Auto-Sync. Closed automatically as soon as capture finishes.                                                           |
| `contextMenus`                                | permissions      | Adds a single right-click context menu item ("Google 이미지에서 '%s' 검색") scoped strictly to Disney+ pages and the extension's Side Panel so learners can visually look up selected subtitle words.                                                                                      |
| `https://*.disneyplus.com/*`                  | host_permissions | Injects the custom dual-subtitle overlay, reads subtitle tracks for the side panel transcript, and connects subtitle-level playback/seek controls on Disney+ playback pages. Does not run on any other website.                                                                     |
| `https://generativelanguage.googleapis.com/*` | host_permissions | Sends the temporary 8.5-second audio clip and nearby subtitle text directly to Google's official Gemini API using the user's own API key when the user explicitly runs the optional AI Auto-Sync feature.                                                                           |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes (only optional user-triggered AI Auto-Sync transmits temporary audio & subtitle text to Google Gemini API; all other data stays local)

| Data Type                    | Collected?                                                                                                  | Transmitted Off-Device?                                                                                | Purpose                                                    | Shared with Third Parties?                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Personally identifiable info | No                                                                                                          | No                                                                                                     | —                                                          | No                                                                                   |
| Health info                  | No                                                                                                          | No                                                                                                     | —                                                          | No                                                                                   |
| Financial info               | No                                                                                                          | No                                                                                                     | —                                                          | No                                                                                   |
| Authentication info          | No (user's own Gemini API key is stored locally only and sent only to Google Gemini API as API auth header) | Only to `generativelanguage.googleapis.com` when user runs AI Auto-Sync                                | Authenticate user's optional Gemini API call               | No                                                                                   |
| Personal communications      | No                                                                                                          | No                                                                                                     | —                                                          | No                                                                                   |
| Location                     | No                                                                                                          | No                                                                                                     | —                                                          | No                                                                                   |
| Web history                  | No                                                                                                          | No                                                                                                     | —                                                          | No                                                                                   |
| User activity                | No                                                                                                          | No                                                                                                     | —                                                          | No                                                                                   |
| Website content              | Yes (temporarily when AI Auto-Sync is enabled)                                                              | Only 8.5s tab audio + nearby subtitle text sent directly to Google Gemini API on explicit user request | Compute 0.01s subtitle timing offset for language learning | Sent directly to Google Gemini API only; no developer server, no other third parties |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
`https://github.com/stockerman7/my-disney-language-player/blob/main/PRIVACY.md`

*(Note: Ensure the GitHub repository is **Public**, OR host `PRIVACY.md` via GitHub Pages / a public GitHub Gist so the Chrome Web Store review team can open the URL without logging in!)*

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
https://github.com/stockerman7/my-disney-language-player/issues

**Homepage URL** [RECOMMENDED]
https://github.com/stockerman7/my-disney-language-player

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.0.2 | 2026-12-06 | Fixed top-right settings trigger position drift and 200ms snap lag during Side Panel open/close using 60fps ResizeObserver-backed 500ms settle tracking and 2-frame lock stability (0% idle CPU). | Draft |
| 1.0.1 | 2026-12-05 | Style tab 2-way Primary/Secondary sub-tabs with live status dots, uniform card size & refined option spacing, compact footer subtitle-hidden badge, and single-line hotkey recording prompt for narrow side panels. | Published |
| 1.0.0 | 2026-12-03 | Initial Chrome Web Store submission: dual custom subtitles, side panel transcript & search, per-episode bookmarks with contiguous one-shot replay and bookmark-only navigation, 14 IME-independent hotkeys, manual & optional Gemini AI 0.01s auto-sync. | Published |

---

## Review Notes

### Known Issues / Limitations
- Reviewers testing on Disney+ require an active Disney+ subscription to play video; provide a brief demo video or clear screenshots showing dual subtitles + side panel + bookmark replay so reviewers can verify functionality quickly.
- AI Auto-Sync is completely optional (OFF by default) and requires the user's own Gemini API key.
