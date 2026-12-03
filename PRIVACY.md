# Privacy Policy for Language Player for Disney+

**Last updated:** 2026-12-03

Language Player for Disney+ is a browser extension designed for language learning while watching videos on Disney+. This policy explains what data the extension accesses, how it is stored, and when any data leaves your device.

## 1. What Data Is Stored Locally

The extension stores the following data **locally on your device only** (using your browser's local extension storage):

- **Subtitle & UI preferences**: Selected primary/secondary subtitle languages, font size, color, shadow, background opacity, vertical position, and custom keyboard shortcuts.
- **Subtitle bookmarks**: Per-episode hashed identifiers of subtitle lines you explicitly star/bookmark.
- **Cached AI sync offsets**: Per-episode subtitle timing offset values (in seconds) computed by the optional AI Auto-Sync feature.
- **Gemini API key (optional)**: Only if you choose to enter your own Google Gemini API key to enable AI Auto-Sync.

No personal profile, account credentials, browsing history, analytics, or tracking telemetry are collected by the developer.

## 2. When Data Leaves Your Device (Optional Features Only)

By default, **all core features (dual subtitles, side panel cue list, search, bookmarks, hotkeys, manual sync) operate 100% locally on your device** without transmitting any data to external servers.

Data is transmitted off your device **only when you explicitly use one of the following optional features**:

1. **AI Auto-Sync (Optional, Off by Default)**
   - When you enter your own Gemini API key and turn on AI Auto-Sync, the extension temporarily captures an 8.5-second audio clip from your active Disney+ tab along with nearby subtitle lines and sends them directly from your browser to Google's official Gemini API (`https://generativelanguage.googleapis.com`) to compute subtitle timing alignment.
   - The audio clip is held only in memory during analysis and is immediately discarded afterward. It is never stored locally or sent to any developer-operated server.
   - Google's handling of Gemini API requests is governed by the [Google Privacy Policy](https://policies.google.com/privacy) and [Gemini API Terms of Service](https://ai.google.dev/gemini-api/terms).

2. **Google Image Search Context Menu (Optional, User-Triggered)**
   - When you highlight text on Disney+ or in the extension's side panel and explicitly click the right-click menu item *"Google 이미지에서 '...' 검색"*, the browser opens a new tab to Google Image Search (`https://www.google.com/search?udm=2&q=...`) with your selected text.

## 3. Data Sharing & Sale

- The developer operates **no backend servers** and receives **none** of your data.
- Your data is **never sold**, rented, or shared with third-party advertisers, data brokers, or analytics providers.

## 4. Data Retention & User Controls

- Local settings, bookmarks, cached sync offsets, and your optional Gemini API key remain on your device until you clear them or uninstall the extension.
- You can clear bookmarks per episode (`Option/Alt + Click` on the star filter button), remove your saved API key from the `[API]` tab, or uninstall the extension at any time to permanently delete all locally stored data.

## 5. Disclaimer

Language Player for Disney+ is an independent, unofficial tool and is not affiliated with, endorsed by, or sponsored by The Walt Disney Company or Disney+.

## 6. Changes to This Policy

If this privacy policy changes, the updated version will be published at this URL with a revised "Last updated" date.

## 7. Contact

For privacy questions or support, please contact: **stockerman7@gmail.com** or open an issue at https://github.com/stockerman7/my-disney-language-player/issues.

---

# 개인정보처리방침 (한국어 요약)

**최종 수정일:** 2026-12-03

- **로컬 저장 전용**: 자막 스타일 설정, 단축키 설정, 에피소드별 북마크, AI 싱크 보정값, 그리고 사용자가 선택적으로 입력한 Gemini API 키는 오직 사용자의 브라우저 로컬 저장소(`chrome.storage.local`)에만 보관됩니다.
- **개발자 서버 미운영**: 개발자는 어떠한 개인정보·시청 기록·분석 로그도 수집하거나 별도 서버로 전송하지 않습니다.
- **선택 기능 사용 시 외부 전송**:
  - **AI 자동 싱크(기본 OFF)**: 사용자가 본인의 Gemini API 키를 등록하고 직접 실행한 경우에만 현재 Disney+ 탭의 8.5초 음성 샘플과 인근 자막 텍스트가 Google 공식 Gemini API(`generativelanguage.googleapis.com`)로 직접 전송되며, 분석 직후 메모리에서 즉시 폐기됩니다.
  - **우클릭 이미지 검색**: 사용자가 드래그한 텍스트로 우클릭 메뉴를 직접 선택한 경우에만 새 탭에서 Google 이미지 검색 페이지가 열립니다.
- **데이터 삭제**: 북마크 전체 삭제(`Option/Alt + 클릭`), `[API]` 탭에서 키 삭제, 또는 확장 프로그램 제거 시 로컬 데이터가 즉시 삭제됩니다.
- **문의**: `stockerman7@gmail.com`
