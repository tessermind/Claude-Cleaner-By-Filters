---
title: Privacy policy · Claude Cleaner with Filters
lang: en
---

[Back to the guide](./) · [Русская версия](ru/privacy.html)

# Privacy policy

Last updated: December 16, 2026

This policy covers the Claude Cleaner with Filters extension for Chrome, published by TSRMD. The extension has no servers, so the developer never receives your data.

## What the extension reads

The extension works only on claude.ai. When you start a scan, it requests through claude.ai's own web interface the list of your chats, your projects, and the content of each chat. It uses the session you are already signed in with; it never sees or stores your password.

It reads chat content to count messages, characters, code blocks, files and tool calls, and to find the words you search for. Chat preview and backup read a chat in full when you ask for them.

## What it stores, and where

Everything stays in your browser, in the site storage of claude.ai:

- For each chat, statistics such as message counts and dates, the first 300 characters of the first message, up to 40,000 characters of your messages and up to 80,000 characters of the whole chat in lowercase (used by the word filters), and attached file names. This lets filters work without downloading every chat again.
- Your filter settings, your own presets, the table layout, the interface language and the backup option.

You can delete the chat statistics and text at any time with the **Clear saved data** button at the bottom of the filter list. The stored text of a chat is also removed when the chat disappears from claude.ai, at the next scan, and when you clear site data for claude.ai in Chrome. Removing the extension does not clear this storage by itself, so use the button first.

## What it sends

The extension sends requests only to claude.ai: to read your chats and, when you confirm, to delete the chats you selected. It contains no analytics, advertising or tracking code and loads no code from the internet.

Backup files are created on your computer and saved to your downloads folder. They are not uploaded anywhere.

## Permissions

- `activeTab` lets the toolbar button open the panel on the current claude.ai tab.
- The content script runs on `https://claude.ai/*` only, because that is where your chats are.

## Sharing and selling data

The developer does not collect, sell or transfer your data to anyone, and does not use it for anything other than the extension's single purpose of finding and deleting chats.

## Changes

If this policy changes, the new version will be published on this page with a new date.

## Contact

Questions about this policy: [open an issue on GitHub](https://github.com/tessermind/Claude-Cleaner-With-Filters/issues).
