# Changelog

All notable changes to Social Organizer are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- On a slow connection a tap on a section answers at once: the tab lights up and a placeholder shows until the screen's code arrives. Before, the old screen stayed and the app looked frozen. The code of the other screens also loads in the background a few seconds after the start.
- A screen whose code cannot load without a connection shows the saved people or an explanation, as intended, instead of "Reload the page".

## [1.1.0] - 2026-12-25

### Added

- A guide on the real screens for newcomers, in all 28 languages: the screen dims, one element stays lit, and a short card explains it. One route is for an empty network, another for the first confirmed acquaintance. It takes the place of the three intro pictures; Help → "Show the tips again" replays it. **Needs the `20261222120000_guide_seen` migration before the API is deployed.**
- Admins have a map of every network at once (`/me/networks`), connected or not: each separate network has its own place and colour, people without connections stand together, and a person or a network can be found on the map, in the list or by name. It opens from the "Admins only" section of the profile and from the statistics.

### Changed

- A new landing: five screens over one live 3D network that looks like the app's own graph, with buttons to the first and the last screen, gentle settling on each step, a pause button, and light and dark themes. The network goes dim softly under the header, with no edge through the menu. The starlings, the photographs and the example people are gone from the landing and How it works.
- Sign-in, the invite page, a public Need, the link that no longer works and "page not found" stand in the landing's look: the same ground, header and headings, with the network beside the step on a computer and above it on a phone. An invite shows the two people and the line between them; on a public Need the "Take part" button is on the first screen of a phone.
- How it works, For groups, For press and the legal pages share the landing's header, ground, margins and headings.
- The e-mail with the sign-in code has the logo and a large code, and a link to the site shows the network in messengers.
- The language list opens with the languages that are likely needed: the current one, those of the device, those most used in the region (by the device's time zone, with no location request) and English. The others follow by name. A browser set to Norwegian now gets Norwegian by default instead of English.
- The dark theme has a brighter teal for buttons and links, the greys of the graph lean towards teal in both themes, and the logo tile looks the same everywhere.
- On Add, "Change link" sits in the address itself. The separate "Personal invitations" action is gone.

### Fixed

- Two first sign-ins with the same Telegram account at the same moment give one account and both succeed. Before, the second one failed, and in rare timing it could remove the account just created.
- About shows the real version with the build's date and commit instead of a fixed 0.1.0.
- Signing out of the iOS app works after a sign-in with Telegram or Google. Before, the app used the old sign-in link again and signed the person straight back in.
- "Continue with Telegram" in the Android and iOS apps returns to the app after the sign-in. Before, it opened the outside browser and the app stayed signed out.
- When Chrome does not open the Android app by itself after a Google sign-in, the page keeps an "open the app" button instead of showing the website.
- The live server no longer puts stack traces into its error answers on deployments where `NODE_ENV` is missing.
- "Continue with Google" on a computer opens Google's account chooser on the first click. Before, the button was replaced by Google's own button, which had to be clicked again.
- The Telegram bot no longer invites people to their own network when they open their own invite link; it says it is their link, as the app does.
- "Learn more" in the bot's welcome and invite messages opens the landing in the reader's language, with a current link preview instead of an old English card.
- Chrome on Android no longer offers to install the website as an app; the site's manifest points to the Social Organizer app on Google Play instead.

## [1.0.0] - 2026-11-20

First public release of the code.

### Added

- A local demo with fictional accounts, a local e-mail outbox, and a quick start for new contributors.
- CI for builds, types, lint, translation keys and Need protocol tests.
- A landing page walkthrough using the app's own screens and Circle graph, with a job-loss example.
- Sharing options for people who have reported Participation in an open Need.
- Public contribution, community conduct, vulnerability reporting and release documentation.
- A page for groups that join together (`/groups`) and a press page (`/press`).
- A cookieless landing counter: campaign tags and the referring site per day, with no personal data.

### Changed

- Invite links are shorter. Newcomers who arrive through a Need link, invite, or Telegram keep their destination through sign-in and onboarding.
- The Circle and related screens show one network figure with reach up to the sixth handshake. The graph is easier to read in the light theme and labels overlap less.
- The app uses consistent wording for Needs and intentions. Empty screens offer a next step.
- Updated brand marks, site icons and crawler files, improved contrast and right-to-left layout, and aligned the native startup and Telegram Mini App colours.
- Deployment settings are configurable for forks. The code is available under AGPL-3.0-or-later.
- The landing picks its language from the link and the server sends localized titles, descriptions and language alternates. The footer links to How it works, groups, privacy, terms, account deletion and press, and the landing says what data is kept.
- Money amounts are written as "300 $" and the number never breaks away from its sign.

### Fixed

- Failed actions give feedback, loading screens show progress, and unknown routes offer a way back. Unknown addresses return HTTP 404.
- Account writes stay tied to the person who started them, proxy errors preserve sign-in, and dismissing a Need counts once.
- The FAQ falls back to English if the requested language has no entries.

### Removed

- Unused workspace stubs, historical one-off scripts, and private material from the public repository.

[Unreleased]: https://github.com/element1965/Social-organizer/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/element1965/Social-organizer/releases/tag/v1.0.0
