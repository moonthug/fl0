# fl0 Rocket.Chat App

Posts fl0's questions with buttons (a choice) or an **Answer…** button that opens a form (a form), and records the first click as the bot's reply in the question's thread. The `rocketchat` channel uses it when a human node has `options`; see [ADR 0011](../../docs/adr/0011-questions-move-to-rocket-chat.md).

```
fl0 ──POST <endpoint>/ask { room, question, options }   (X-Fl0-Secret) ──► App posts the question, returns { roomId, msgId }
fl0 ──POST <endpoint>/close { roomId, msgId, note? }    (X-Fl0-Secret) ──► App swaps the buttons for the note
click / form submit ──► App posts "✅ <value>, answered by <name>" in the thread and swaps the buttons for that line
```

## Build and install

1. `pnpm --filter @fl0/rocketchat-app package` writes `app/dist/fl-zero_<version>.zip`.
2. As a Rocket.Chat admin: **Administration → Apps → Private apps → Upload private app**, and pick the zip.
3. In the App's **Settings**, set:
   - **fl0 shared secret**: any long random string, also set as `FL0_ROCKETCHAT_APP_SECRET` for fl0.
   - **Bot username**: the user fl0 signs in as (`FL0_ROCKETCHAT_USER_ID`'s username). Questions and answers are posted as this user, and the channel only reads answers from it.
4. On the App's **Details** page, copy the `ask` endpoint URL and drop the trailing `/ask`. Set that as `FL0_ROCKETCHAT_APP_URL`, for example `https://chat.example.com/api/apps/private/<appId>/<hash>`.

With neither `FL0_ROCKETCHAT_APP_*` variable set, fl0 asks in plain text, and setting only one stops fl0 with an error. A typed reply in the thread answers either way.

## How an answer reaches fl0

The App never calls fl0. Its thread reply carries `{ value, by }` as JSON in the id of a block starting with `fl0.answer:`. The channel reads that from the bot's thread replies, live and on catch-up. A message's `customFields` are not used: Rocket.Chat rejects them unless an admin enables `Message_CustomFields_Enabled` and adds `fl0` to the `Message_CustomFields` schema.

## Layout

- `app/`: what `rc-apps` packages. `Fl0App.ts` wires the Apps-Engine to plain handlers in `app/src/`. `rc-apps` compiles every `.ts` file under `app/`, so tests live outside it.
- `@rocket.chat/ui-kit` and `@rocket.chat/icons` are devDependencies only because `rc-apps` resolves every module the Apps-Engine's type definitions import, and pnpm doesn't install them for it; nothing here imports them.
- `test/`: vitest tests of the handlers, with hand-rolled fakes in place of the room reader, message creator and persistence.
