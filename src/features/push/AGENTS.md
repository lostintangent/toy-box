# Push

Push carries a server's events to the Toy Box phone app through APNs. Every server is self-hosted
but pushes to the same app, so each one sends Apple's exact request through the
[relay](../../../relay/README.md), which holds the app's Apple key and adds only its credential and
the app's topic. Push owns install registrations, their opaque topic subscriptions, and delivery:
priority, expiry, retries, token pruning, and telling publishers when a topic gains its first
follower or loses its last.

A publisher owns what it sends. Channels is the only one today: its `server/push.ts` and
`model/push.ts` decide what notifies and when, render alerts and Live Activity content, name its
topics, and count the badge.

## Publishing

Publication is lazy. `publish` and `publishBadge` do nothing for topics no device follows, and both
take a factory, so a publisher builds content only when someone will receive it. `observeTopics`
lets a publisher hold an expensive source, such as a Channel's stream, only while its topic is
followed. A new publisher names its own topics and events, and Push doesn't change.

## Lifecycle

Registrations and subscriptions are SQLite rows that survive restart. Delivery state, including
pending updates, what each Activity last received, and badge counts, is process-local and
best-effort, so a restarted server resends current state rather than resuming. One serial queue
runs every reload and send, so deliveries never overlap each other or a reload.

## Native contract

The phone app manages its registration through two resources, with identities only in the path:

| Route                                                 | Contract                                                       |
| ----------------------------------------------------- | -------------------------------------------------------------- |
| `PUT /api/v1/push/{registrationID}`                   | `{ token, environment }`, 201 for a new install, else 204      |
| `DELETE /api/v1/push/{registrationID}`                | removes the install and its subscriptions                      |
| `PUT /api/v1/push/{registrationID}/topics/{topic}`    | `{}` for alerts, or `{ token, startedAt }` for a Live Activity |
| `DELETE /api/v1/push/{registrationID}/topics/{topic}` | unsubscribes                                                   |

Subscribing an unknown install returns 404. Alerts arrive display-ready, because the phone's
notification service only routes them by registration and reloads widgets, never fetching content.

## Changing it safely

- Alert text and Activity content pass through the relay and Apple without application-level
  encryption, as the user approved. Adding content to a payload is the user's privacy decision.
- The relay serves every installed server version, so the request it accepts stays fixed, and a
  payload change never needs a relay change.
- Tests drive `PushService` through a fake `PushSender` and can't reach APNs. A delivery change
  isn't proven until a real device receives it.
