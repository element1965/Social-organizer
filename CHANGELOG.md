# Changelog

All notable changes to Social Organizer are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- A history of two kinds. Everyone signed in sees on a person's page how many Needs they were told about and how many closed Needs they took part in, and can open the second list: whose Need, when it closed, who else took part. Sums show only to that Need's author and participants. The list of notifications (from whom, through whom, when, opened or not) is only for the person themselves.
- The page of a closed Need shows how it went: when it started, how many people were told in each wave, the finished cycles, the participants and the total, when it closed. For Needs closed before this release the waves are not shown, because their entries were cleaned up.
- The author can remove the chat link from a closed Need.
- "Write to support" on a Need and on a person's page. The message reaches the team with a link to what it is about.
- Visit statistics of the public pages in our own Umami: pages, sources and campaign labels, countries and cities, devices, landing buttons and sign-ups. No cookies, no invite tokens or Need ids, and the IP address is not stored. The Privacy Policy describes it in all 28 languages.
- The visit statistics show which sections of the landing hold attention: seconds on the screen per section, how far down the page is read, and heat maps of presses and scrolling. No session recording, no typed text, no mouse movements. The Privacy Policy says so in all 28 languages.

### Changed

- "Connect Telegram" says in Telegram which account is meant and waits for "Connect" or "Cancel". When two accounts become one, the page where the button was pressed asks once more. In all 28 languages.
- One address can make at most 3,000 API calls a minute, however they are packed into requests.
- There is no limit on the number of acquaintances any more. 150 stays in the texts as a reference point for a network that works at full strength. The landing no longer says "up to 150": it calls 150 a reference point for the calculation, says that the number of connections is not limited, and invites the people you know personally without a number. In all 28 languages.
- Anybody signed in can report a Need: the minimum of 5 people in the first handshake and 10 in the network is gone, with its progress bars, the ring on the Need tab, the "You can report a Need" event and the count of acquaintances who have 5 connections. With nobody in the network yet, the form says that nobody will be told and points to Add. The page for groups explains the start without the numbers.
- Add no longer repeats the list of people already added: it shows only those who wait for your confirmation. Everybody else is in People, by handshake.
- Link previews, search results and the browser tab of the home page say what the project is: P2P mutual aid and direct cooperation, free, open source, non-commercial. In all 28 languages.
- One rule for contacts, the same for everybody: they are visible to a confirmed acquaintance, to people notified about an open Need, and between the author and a participant of one Need, also after it is closed.
- Entries about Needs are kept for good; only other notices are cleaned up after a week.
- A person's own closed Needs moved from Activity to the Need tab.
- A new landing after the author's mockup V6, with his words: four handshakes from you to a stranger on the live network, drawn as in the app; a calculator of how far your own circle reaches; and Crowdfunding of Intentions played from both sides, with an example group chat. It speaks all 28 languages of the app, Arabic and Hebrew from right to left. One button at the top opens the language window, with the languages of the device and of the region, English and Ukrainian first.
- On the landing the people of the chain are live portraits instead of drawings (generated, nobody real): calm, thoughtful or smiling, they blink, look aside and take turns, fifteen people in five places. The people you know in the network are photos too, as in the app: the nearest ones that have room show their face, the others stay dots, and nobody covers anybody. The names of the chain no longer crowd each other on a phone, and larger text sizes fit. The pause buttons are gone: the network stands still for people who ask for reduced motion. On a computer the way in shows the code that opens the right app store on a phone. The network lies in the page and scrolls with it instead of catching up a moment later.
- The home screen starts with your network's figures right under the graph, then all events in one place, or "All quiet" with the button to add a person, then the handshakes and the example. The figures and their "Remind" button take one row. The people count and the logo left the top of the screen (the logo stands in the centre of the graph), and the handshake rows show real counts only.
- The "Remind them" message, and the text that "Remind" on People shares, speak of the whole own circle: if each of us invites 30–40 people, hundreds two handshakes away could hear about your Need or mine, so send each person you know a separate link. In Telegram the button says "Add people I know". In all languages.
- Anyone in the network can be muted from their page, not only a direct acquaintance. They stay on the graph and stay a way to the people behind them. A muted person's request to connect waits in the app without a push or a Telegram message.
- The app starts sooner: the loader shows as soon as the page arrives, before the styles, and the browser asks for the first screen's code, the language and the data at the same time instead of one after another. Visitors in other languages no longer wait for English first. An invite asks who invites together with the code, so the guest waits once.
- The graph stops drawing while nothing on it moves or while it is covered, and changes elsewhere on the home screen no longer redraw it. A phone's processor and battery rest. Photos come nearest first, twelve at a time.
- The landing's network appears in small steps after the text, so the page does not freeze at the start.
- A hidden tab and an app without a connection stop asking the server for news and catch up on return.
- Scripts and styles are sent in a smaller, better compressed form.
- The server needs about 29% less memory under load and asks Redis for work about 70% less often when nobody is using the app. All clock jobs share one queue; the old queues are removed on the first start.
- The home screen, the network screen and the 20-second refresh ask the database for each fact once per request. The home screen makes 5 to 6 fewer queries.
- Profile photos from Telegram and Google are kept in the server's memory for 6 hours, and the browser remembers for a day that a person has no photo. Showing a circle no longer waits for Telegram each time.
- Files from the bot are passed on as they arrive instead of being read into memory whole.
- The offline copy of the circle's contacts is read in groups of 50 people with one request instead of one request per person.

### Removed

- The switch that hid contacts.
- Complaints about a Need, reviews by acquaintances, votes and holds by an admin. Their tables stay unused until a later release.
- The Participation summary with sums, the counts of received marks on a profile, and the given and received lists for admins.

### Security

- A sign-in link prepared by someone else can no longer attach a person's Google or Apple account to the account that made it.
- Site photos and names are checked and escaped in bot messages, direct connection requests and sign-in link codes have hourly limits, and only the newest link code works.
- Every answer carries `Strict-Transport-Security`, `nosniff` and a referrer policy.

### Fixed

- The landing asks again for its photos and logo when they fail to load. A page opened while the server was being replaced, or on a weak connection, stayed with empty circles until it was reloaded.
- "Remind them" counts only people it can reach, by Telegram or a push. Before, people with neither were counted as reminded, and a press that reached nobody still used up the week.
- On a slow connection a tap on a section answers at once: the tab lights up and a placeholder shows until the screen's code arrives. Before, the old screen stayed and the app looked frozen. The code of the other screens also loads in the background a few seconds after the start.
- A screen whose code cannot load without a connection shows the saved people or an explanation, as intended, instead of "Reload the page".
- After deleting an account, the person can register again with the same Google, Apple, Telegram or e-mail.
- Mailings and clean-up no longer remove a person who blocked the bot but can sign in another way.
- A support message is not lost when Telegram does not answer. A scheduled post with a photo or video continues after a restart from where it stopped, and nobody gets it twice.
- Empty or cut-off translations of circle messages are no longer saved. Messages to the circle are translated without the names in them.
- People who open the site from one address (the Wi-Fi of a meeting, a mobile operator) no longer run out of requests while the app's files load. The files have a limit of their own; the limit on pages and data is the same as before.
- A Need is published even if its first round of notices fails; the round is tried once more after a minute.
- Two people who press "connect" at the same moment get one connection and no leftover request.
- With reduced motion, the first opening of the graph shows the whole network. Before, the camera could stay too close for the first seven seconds.
- The page of a person at the 4th to 6th handshake no longer slides sideways on a phone: the chain of people narrows to fit.

### Removed

- Unused web code: two explainer figures, a text field, style rules and 68 translation keys in all languages.
- Server procedures and services that neither the app nor older app versions call: currency conversion, seven statistics procedures and eleven others.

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
