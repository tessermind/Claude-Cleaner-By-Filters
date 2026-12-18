# Chrome Web Store: what to enter

Dashboard: https://chrome.google.com/webstore/devconsole

## Package

Upload `dist/claude-cleaner-with-filters-<version>.zip` (build it with `npm run zip`).
Name, short description and the toolbar title come from `extension/_locales/*/messages.json` in all 10 languages.

## Store listing tab

- Description: `store/listing/en.txt` for English (default). For the other languages, switch the language in the listing editor and paste `store/listing/<code>.txt`.
- Category: Productivity → Tools (or "Workflow & Planning").
- Language: English.
- Store icon: `extension/icons/128.png`.
- Screenshots (1280×800): `store/screenshots/1-table.png`, `2-preview.png`, `3-filters.png`, `4-delete.png`. They show made-up chats from `store/source/demo.html`, not real data.
- Small promo tile (440×280): `store/promo-440x280.png`.
- Official URL: none. Homepage URL: https://tessermind.github.io/Claude-Cleaner-With-Filters/
- Support URL: https://github.com/tessermind/Claude-Cleaner-With-Filters/issues
- Mature content: No.

## Privacy practices tab

Single purpose:
> Find chats on claude.ai that match the user's filters and delete the ones the user confirms.

Permission justification:
- `activeTab`: The toolbar button opens the extension's panel on the claude.ai tab the user is looking at. No other tab is accessed.
- Host permission (content script on `https://claude.ai/*`): The panel runs on claude.ai and uses claude.ai's own web endpoints, with the user's existing session, to list the user's chats, read them for statistics and preview, and delete the chats the user confirms.

Remote code: **No, I am not using remote code.** All code is in the package; there is no eval and nothing is loaded from the network.

Data usage, check:
- **Personal communications**: the extension reads the user's chat messages on claude.ai to count and filter them.
- **Website content**: chat titles, messages and file names from claude.ai.

Leave the others unchecked (no personally identifiable info, health, financial, authentication, location, web history, user activity tracking).

Certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

Privacy policy URL: https://tessermind.github.io/Claude-Cleaner-With-Filters/privacy.html

## Distribution tab

- Free.
- Visibility: Public (or Unlisted first, to test the store build yourself).
- Regions: all.

## Notes for the reviewer (optional field)

> The extension works only on claude.ai and needs a signed-in claude.ai account with some chats. Click the toolbar icon on claude.ai, then "Scan chats", then pick a preset on the left. Nothing is deleted without a confirmation dialog, and starred chats are never deleted. No data leaves the browser except requests to claude.ai itself.
