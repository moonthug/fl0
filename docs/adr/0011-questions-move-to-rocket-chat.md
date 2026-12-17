# Human-node questions move from Matrix to Rocket.Chat, and an answer is still a reply in the question's thread

A human node with answer options, such as yes or no, should take a single click, from a phone as well as a desk. Matrix can't put a button in a message: widgets show only in a side panel, and only on Element Web and Desktop. Rocket.Chat's UIKit puts buttons in the message on web, desktop and mobile, and opens a form as a modal.

## Decision

- **Rocket.Chat replaces Matrix as the chat channel.** A human node asks with `{ "type": "rocketchat", "room": "#fl0" }`; the room is a `#name` or a room id. The Matrix adapter is retired once no Flow uses it.
- **Buttons and forms come from a fl0 Rocket.Chat App.** The channel's `ask` calls the App's endpoint with a shared secret. The App posts the question with a button per option as fl0's bot user, and returns `{ roomId, msgId }` as the ask's reference. A node with fields opens them as a modal.
- **A click becomes a reply in the question's thread.** The App posts it as the bot, with `customFields.fl0 = { value, by }`, and swaps the buttons for "✅ Approve, by alex". The channel listens to the thread as it does without the App: realtime, with a catch-up read after any downtime, and the first answer wins ([ADR 0007](0007-human-nodes-ask-on-several-channels.md), unchanged). The App never calls fl0, so fl0 needs no endpoint the chat server can reach.
- **A typed reply still answers.** The channel reads a person's plain reply against the node's options, so questions work before the App is installed, and on clients without UIKit.
- **fl0 signs in as its own bot user** with a personal access token, from `FL0_ROCKETCHAT_URL`, `FL0_ROCKETCHAT_USER_ID` and `FL0_ROCKETCHAT_TOKEN`, kept outside the repo.

## Considered Options

- **Matrix widgets that post the answer as the person.** Rejected: they show only in a side panel on Element Web and Desktop, not on a phone, and not in the message.
- **A widget that posts to an fl0 endpoint, with the person proven by Matrix OpenID.** Rejected: fl0 would need a public endpoint and OpenID checks. The thread would also stop being the one record of the answer, so catch-up would need a second path.
- **Rocket.Chat's legacy attachment buttons.** Rejected: they can't open a form, and a click posts text as the person, which reads as a typed reply.

## Addendum: the answer rides in a block, not customFields

Rocket.Chat refuses a message's `customFields` unless an admin turns on `Message_CustomFields_Enabled`, which is off by default. Even then, the default `Message_CustomFields` schema allows only `priority`. So the App's reply carries `{ value, by }` as JSON in the id of a block starting with `fl0.answer:`, and the channel reads that instead. Rocket.Chat stores and returns a message's blocks unchanged, so the answer needs no workspace setting.
