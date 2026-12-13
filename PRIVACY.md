# Privacy Policy for Language Player for Disney+

**Last updated:** 2026-12-13

Language Player for Disney+ is a browser extension designed for language learning while watching videos on Disney+. This policy explains what data the extension accesses, how it is stored, and when any data leaves your device.

## 1. What Data Is Stored Locally

The extension stores the following data **locally on your device only** (using your browser's local extension storage):

- **Subtitle & UI preferences**: Selected primary/secondary subtitle languages, font size, color, shadow, background opacity, vertical position, Side Panel subtitle list text size, custom keyboard shortcuts, Chunk Mode toggle, Chunk Display Filter preset/categories, and search tab preference.
- **Subtitle bookmarks**: Per-episode hashed identifiers of subtitle lines you explicitly star/bookmark (LRU max 200 episodes).
- **Cached AI sync offsets**: Per-episode subtitle timing offset values (in seconds) computed by the optional AI Auto-Sync feature.
- **Cached chunk analysis**: Per-episode compact linguistic chunk metadata (phrasal verbs, idioms, definitions) computed by the optional Chunk Mode feature (byte-budgeted LRU up to 200 episodes / 7.5MB max) to avoid redundant API requests.
- **Gemini API keys (optional)**: Only if you choose to enter your own Google Gemini API key(s) for AI Auto-Sync and/or Chunk Mode.
- **Session tab ID (`chrome.storage.session`)**: A temporary browser tab ID used only to reuse a single Google Search tab during the current browser session when Chunk Mode search tab reuse is enabled. Cleared automatically when the browser closes.

No personal profile, account credentials, browsing history, analytics, or tracking telemetry are collected by the developer.

## 2. When Data Leaves Your Device (Optional Features Only)

By default, **all core features (dual subtitles, side panel cue list, search, bookmarks, hotkeys, manual sync, local fallback chunk dictionary, subtitle click replay) operate 100% locally on your device** without transmitting any data to external servers.

Data is transmitted off your device **only when you explicitly use one of the following optional features**:

1. **AI Auto-Sync (Optional, Off by Default)**
   - When you enter your own Gemini API key and turn on AI Auto-Sync, the extension temporarily captures an 8.5-second audio clip from your active Disney+ tab along with nearby subtitle lines and sends them directly from your browser to Google's official Gemini API (`https://generativelanguage.googleapis.com`) to compute subtitle timing alignment.
   - The audio clip is held only in memory during analysis and is immediately discarded afterward. It is never stored locally or sent to any developer-operated server.

2. **Chunk Analysis & Alt/Option Single-Word Meaning Lookup (Optional, Off by Default)**
   - When you enable Chunk Mode and enter your own Gemini API key in `[API] > Chunk`, the extension sends sliding-window subtitle dialogue lines (~60 lines around your playback position) — or a single hovered word with its subtitle sentence when you hold `Alt`/`Option` — directly from your browser to Google's official Gemini API (`https://generativelanguage.googleapis.com`) to extract English idioms, phrasal verbs, and concise English definitions.
   - Google's handling of Gemini API requests is governed by the [Google Privacy Policy](https://policies.google.com/privacy) and [Gemini API Terms of Service](https://ai.google.dev/gemini-api/terms).

3. **Google Search Lookup (Optional, User-Triggered)**
   - When you click a `[means]` or `[image]` icon inside the Chunk hover popup, or right-click selected text and choose *"Search Google Images for '...'"* (*"Google 이미지에서 '...' 검색"*), the browser opens (or reuses) a tab to Google Search (`https://www.google.com/search?...`) with your chosen phrase or word.

## 3. Data Sharing & Sale

- The developer operates **no backend servers** and receives **none** of your data.
- Your data is **never sold**, rented, or shared with third-party advertisers, data brokers, or analytics providers.

## 4. Data Retention & User Controls

- Local settings, bookmarks, cached sync offsets, cached chunk analysis, and your optional Gemini API keys remain on your device until you clear them or uninstall the extension.
- You can clear bookmarks per episode (`Option/Alt + Click` on the star filter button), re-analyze the current episode or clear all cached chunk analysis (`Re-analyze Chunks` / `Reset All Cache` in `[API] > AI Chunk`), remove your saved API key(s) from the `[API]` tab, or uninstall the extension at any time to permanently delete all locally stored data.

## 5. Disclaimer

Language Player for Disney+ is an independent, unofficial tool and is not affiliated with, endorsed by, or sponsored by The Walt Disney Company or Disney+.

## 6. Changes to This Policy

If this privacy policy changes, the updated version will be published at this URL with a revised "Last updated" date.

## 7. Contact

For privacy questions or support, please contact: **stockerman7@gmail.com** or open an issue at https://github.com/stockerman7/language-player-for-disney-plus/issues.

---

# 개인정보처리방침 (한국어 요약)

**최종 수정일:** 2026-12-13

- **로컬 저장 전용**: 자막 스타일 설정, 단축키 설정, 에피소드별 북마크, AI 싱크 보정값, 에피소드별 컴팩트 청크 분석 캐시(7.5MB 바이트 예산 LRU, 최대 200편), 그리고 사용자가 선택적으로 입력한 Gemini API 키는 오직 사용자의 브라우저 로컬 저장소(`chrome.storage.local`)에만 보관됩니다.
- **개발자 서버 미운영**: 개발자는 어떠한 개인정보·시청 기록·분석 로그도 수집하거나 별도 서버로 전송하지 않습니다.
- **선택 기능 사용 시 외부 전송**:
  - **AI 자동 싱크(기본 OFF)**: 사용자가 본인의 Gemini API 키를 등록하고 실행한 경우에만 현재 Disney+ 탭의 8.5초 음성 샘플과 인근 자막 텍스트가 Google 공식 Gemini API(`generativelanguage.googleapis.com`)로 직접 전송되며, 분석 직후 메모리에서 즉시 폐기됩니다.
  - **청크 분석 및 `Alt`/`Option` 단어 뜻 조회(기본 OFF)**: 사용자가 청크 모드를 켜고 본인의 청크용 Gemini API 키를 등록한 경우에만 현재 재생 구간 인근 대사(약 60줄) 또는 `Alt`/`Option`으로 조회한 단어와 해당 문장이 Google 공식 Gemini API로 직접 전송됩니다.
  - **Google 검색 열기**: 사용자가 팝업 내 `means`/이미지 검색 아이콘을 클릭하거나 우클릭 이미지 검색 메뉴를 선택한 경우에만 Google 검색 탭이 열립니다.
- **데이터 삭제**: 북마크 전체 삭제(`Option/Alt + 클릭`), `[API] > AI 청크` 탭의 `다시 청크 분석` 또는 `전체 캐시 초기화`, `[API]` 탭에서 키 삭제, 또는 확장 프로그램 제거 시 로컬 데이터가 즉시 삭제됩니다.
- **문의**: `stockerman7@gmail.com`
