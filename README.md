# Claude Cleaner with Filters

A Chrome extension that finds junk chats on claude.ai with filters and deletes them in bulk. It reads each chat once, counts messages, characters, code, files and tool calls, and lets you select chats by 35 filters or 11 presets. Starred chats are never deleted.

The extension is unofficial and not affiliated with Anthropic.

- [Guide and documentation](https://tessermind.github.io/Claude-Cleaner-With-Filters/) ([на русском](https://tessermind.github.io/Claude-Cleaner-With-Filters/ru/))
- [Privacy policy](https://tessermind.github.io/Claude-Cleaner-With-Filters/privacy.html)
- [Download a build](https://github.com/tessermind/Claude-Cleaner-With-Filters/releases)

## Support

The extension is free. You can support it on [Ko-fi](https://ko-fi.com/oscarlumiere) or [Boosty](https://boosty.to/iozz).

## Development

Requires Node.js 20 or newer.

```
npm install
npm test        # builds i18n.js and _locales, runs the jsdom test suite
npm run zip     # writes dist/claude-cleaner-with-filters-<version>.zip
```

The extension source is in `extension/`. Interface strings live in `locales/<lang>.json`, with English as the reference; `tools/build.mjs` checks that every language has the same keys, placeholders and plural forms, then generates `extension/i18n.js` and `extension/_locales/`. Don't edit those two by hand.

To try local changes, open `chrome://extensions`, turn on Developer mode, click Load unpacked and pick the `extension` folder. After editing, click the reload icon on the extension card and reload the claude.ai tab.

## Credits

Made by [Oscar Lumiere](https://github.com/oscarlumiere), published by TSRMD.

Assistance — [Claude Code](https://www.anthropic.com/claude-code)
