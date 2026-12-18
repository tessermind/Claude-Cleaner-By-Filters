---
title: Claude Cleaner with Filters
description: A Chrome extension that finds junk chats on claude.ai with filters and deletes them in bulk.
lang: en
---

[Русская версия](ru/) · [Privacy policy](privacy.html)

Claude Cleaner with Filters is a Chrome extension for people with hundreds of chats on claude.ai. It reads each chat once, counts messages, characters, code blocks, files and tool calls, and then lets you pick the chats to delete with filters. One-word translation requests, empty chats, and questions you asked twice can be cleared in a few minutes while the long working chats stay.

The extension is free, unofficial, and not affiliated with Anthropic.

## Install

**From the Chrome Web Store.** The link will appear here after the store review.

**From a zip file** (for testing before the store release):

1. Download the latest `claude-cleaner-with-filters-*.zip` from [Releases](https://github.com/tessermind/Claude-Cleaner-With-Filters/releases) and unzip it into a folder you won't delete.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** in the top right corner.
4. Click **Load unpacked** and choose the unzipped folder (the one with `manifest.json` inside).

To keep the button in view, click the puzzle-piece icon on the Chrome toolbar and pin Claude Cleaner with Filters.

## Step-by-step guide

You need to be signed in to claude.ai in the same browser.

### 1. Open the panel

Open [claude.ai](https://claude.ai) and click the extension's broom icon. A panel opens on top of the page. Clicking the icon again or pressing Esc closes it. If you click the icon on another site, it opens claude.ai in a new tab.

If the panel doesn't open on a claude.ai tab that was already open before you installed the extension, the extension reloads that tab. Click the icon once more after it loads.

### 2. Scan your chats

Click **Scan chats**. The extension downloads each chat once and keeps short statistics about it in your browser. With a thousand chats this takes a few minutes; the progress bar along the bottom edge shows how far it got.

You can press **Stop** at any time. Everything read so far is kept, and the next scan continues from that point.

Later scans are fast: only new and changed chats are read again. When new chats appear on the site, the button changes to **Refresh** with the number of new chats next to it.

### 3. Choose what to delete

On the left there is a preset list and the filters under it. Start with a preset, for example "One-off questions: one question, one answer". The table on the right shows the chats that match, with a tick next to each one.

Look through the list before deleting:

- Hover over the eye icon next to a title to read the chat without leaving the panel. Click the eye to keep the preview open.
- Untick any chat you want to keep. You can also tick chats by hand that the filters didn't catch.
- Click a column header to sort by it.

If nothing is ticked, the extension won't delete anything. While no filter is on, no chats are selected.

### 4. Delete

The bottom bar shows how many chats are ticked. Leave **Backup before deleting** on unless you are sure you don't need the text. Then click **Delete**.

The extension asks for confirmation, downloads a JSON file with the full text of the chats it is about to delete, and then deletes them. The number on the button counts down as it goes. Deletion on claude.ai can't be undone; the backup file is the only copy left.

The claude.ai sidebar still shows deleted chats until you reload the page.

## What protects important chats

- Starred chats are never deleted. Their tick boxes are disabled, and the extension skips them even if you select them with a filter.
- Ten of the eleven built-in presets skip chats that belong to a project, and six of them also skip chats with code, artifacts or attached files.
- With no filter turned on, nothing is selected for deletion.
- Before deleting, the extension shows how many chats it will delete and waits for you to confirm. The focus is on **Cancel**, so pressing Enter by accident doesn't delete anything.
- Right before deleting, the extension reloads the chat list and skips chats that were starred or deleted after the scan.
- If some chats can't be read for the backup, the extension tells you how many and asks again before deleting.

To keep a chat no matter what filters you use, star it on claude.ai.

## Presets

| Preset | What it selects |
|---|---|
| Empty | Chats where Claude never replied |
| Accidental starts | One message of up to 20 characters, no files |
| One-off questions | One question and one answer, no code, artifacts or files |
| Quick lookups | Up to 3 questions averaging under 200 characters |
| Quick sessions | Up to 4 questions, all within 5 minutes |
| Abandoned | Your last message got no reply, up to 3 questions |
| Repeats | You asked the same first question again in a newer chat; the newest one stays |
| One-off web searches | Up to 2 questions where Claude searched the web |
| Unread replies older than a month | Claude's last reply was never opened, and the chat hasn't changed for 30 days |
| Old and inactive | Unchanged for 180 days |
| Old and short | Unchanged for a year, up to 5 questions |

Every preset except Empty skips chats in projects. You can change any preset's filters after choosing it and save the result as your own preset with the **+** button.

## Filters

All enabled filters apply at the same time: a chat is selected only if it passes every one of them. Number filters take a "from" and "to" value; either can be left empty.

**Size.** Your messages, Claude's replies, messages in total, characters in your messages, in Claude's replies and in total, the length of the first question, the average length of your messages, the longest reply, and the number of edits and regenerations.

**Time.** Creation date, last change date, days without changes, and how many minutes passed between the first and the last message.

**State.**
- Your last message got no reply.
- A newer chat starts with the same question.
- Claude's last reply was never opened.
- The chat has no title.

**Text.** "Contains words" and "Doesn't contain words" search the title, the summary, the first message, your messages, the whole chat or file names. You can list several words separated by commas, require all of them, or use regular expressions. Use "Doesn't contain words" to protect chats about a subject you care about. There is also a filter for links in your messages, and one for the script of the first message (Latin, Cyrillic, Chinese/Japanese/Korean, Arabic).

**Content.**
- Attached files and images.
- Code blocks in replies.
- Artifacts and created files.
- Any tool use, and separately web search, browser control, MCP connectors and extended thinking.
- A specific tool picked from a list.

**Project and model.** The project the chat belongs to, the model it used, and claude.ai's internal "sensitive data" flag. claude.ai sets that flag itself and doesn't document when, so most people won't need this filter.

## Table

Right-click a column header to rename it, remove it, replace it with another column, or add one next to it. Drag headers to change the order and drag the right edge of a header to change the width. The **Columns** button adds hidden columns or restores the default set. The table remembers your layout.

## Backups

**Download backup** saves the selected chats as a JSON file without deleting anything. The file has everything claude.ai returns for each chat: messages, their order and branches, attachment names and extracted text. You can open it in any text editor.

## Language

The panel is available in English, Russian, Spanish, Portuguese (Brazil), German, French, Italian, Japanese, Korean and Simplified Chinese. It follows your browser language; to change it, use the language menu at the top of the panel.

## Support

The extension is free. If it saved you time, you can support its development on [Ko-fi](https://ko-fi.com/oscarlumiere) or [Boosty](https://boosty.to/iozz). The same links are behind the **Support** button at the top of the panel.

## Questions

**Does the extension send my chats anywhere?** No. It talks only to claude.ai, using the session you are already signed in with. The statistics and settings stay in your browser. The [privacy policy](privacy.html) lists exactly what is stored.

**Why does the first scan take so long?** The extension has to download every chat to count its messages and content. It does this once; later scans read only what changed.

**I deleted a chat by mistake.** claude.ai has no trash bin, so the chat can't be restored there. Its full text is in the backup JSON file in your Downloads folder, if the backup option was on.

**How do I remove the stored statistics?** Click **Clear saved data** at the bottom of the filter list. The extension keeps the statistics in claude.ai's site storage, so removing the extension alone doesn't delete them; clear them with that button first.

**Something doesn't work.** Open an [issue on GitHub](https://github.com/tessermind/Claude-Cleaner-With-Filters/issues) and describe what you did and what happened. Don't paste chat text or backups into the issue.

---

Made by [Oscar Lumiere](https://github.com/oscarlumiere). Published by TSRMD.
