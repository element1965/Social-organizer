# Social Organizer

Social Organizer is a non-commercial, open-source utility that helps people self-organize into a referential network for peer-to-peer mutual aid and direct cooperation. People use it to map their direct and indirect relationships, making existing but latent social connections visible. Through this network, they inform each other of urgent and recurring financial needs and indicate their willingness to contribute. The utility keeps a record of participants' activity. It neither holds nor transfers money. People make arrangements and transfer money directly outside the utility.

It is the open-source utility of **EXODUS 2.0**, a digital societal innovation: direct peer-to-peer coordination of people who are already connected, without a central authority.

A Need notifies up to one person per dollar requested, nearest by handshakes first.

<img src="apps/web/public/landing/app/circle-graph-dark.webp" width="200" alt="The Circle screen showing a network of acquaintances by handshake distance">

## How people connect

A person enters someone's network only by two confirmations: A sends a personal one-time link, B accepts it, and A confirms the acquaintance. Until A confirms, they are not connected and no slot is used.

- **Invite link.** Every copy or share in the app makes a new link that works for one person. A second person opening a used link is asked to get a new one.
- **Meeting QR.** A code made for the person in front of you. Reading it sends a request, and the owner confirms it right on the QR screen.
- **Need link.** Opening someone's Need sends its author a request in the same way. Viewing the Need and declaring an intention do not wait for it.
- **Shake** (both people accept) and a request from a person's page or from "You may know each other" work as before.

The inviter is told at once, in the app and in Telegram. An unconfirmed request disappears after 24 hours. A confirmed acquaintance is never removed; a person can mute anyone in their network instead, however far: the muted person stays on the graph, but notifications about their Needs and their reminders stop, and their connection request waits in the app without a message. There is no limit on the number of acquaintances: 150 is a reference point for a network that works at full strength, not a cap.

## What stays visible

- **On a person's page:** how many Needs they were told about, and the closed Needs they took part in. The list of notifications is only for the person themselves.
- **On a closed Need:** when it started, how many people were told in each wave, the participants and the total against the amount. Sums per person show only to the author and the participants.
- **Contacts:** one rule for everybody. A confirmed acquaintance sees them, so do people notified about an open Need, and the author and a participant of the same Need, also after it is closed.

There are no ratings, complaints or votes. "Write to support" on a Need or a person's page sends a message to the team.

## Try it

[Website](https://www.orginizer.com) · [Google Play](https://play.google.com/store/apps/details?id=com.socialorganizer.app) · [App Store](https://apps.apple.com/app/id6768132198) · [Telegram @socialorganizer_bot](https://t.me/socialorganizer_bot)

## Theory

- Andrei Lubalin, [*From Human Behaviour to Social Coordination*](https://zenodo.org/records/21629935), a report on the research programme behind Social Organizer (Zenodo, 2026). Also on the [P2P Foundation wiki](https://wiki.p2pfoundation.net/From_Human_Behaviour_to_Social_Coordination).
- Andrei Lubalin, [*Discovery of the Law of Autocatalytic Inevitability*](https://doi.org/10.5281/zenodo.15778286), a preprint on network self-organization (Zenodo, 2025).
- Questions about the theory: the [DSI EXODUS 2.0 assistant](https://chatgpt.com/g/g-MXYLLg8W3-dsi-exodus-2-0).

## Quick start

Run it locally in five minutes with Git, Node.js 22.18+, pnpm 10.4.1 and Docker with Compose.

```bash
git clone https://github.com/element1965/Social-organizer.git
cd Social-organizer
docker compose up -d --wait
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
cp packages/db/.env.example packages/db/.env
pnpm install
pnpm db:setup
pnpm dev
```

Open [localhost:3060](http://localhost:3060), sign in with e-mail as `anna@test.local`, and read the six-digit code from `apps/api/so-dev-mail.log`. In PowerShell, use `Copy-Item` and, if script execution is disabled, `pnpm.cmd`. [More setup options](docs/development.md).

## How to help

[Work on the code or a translation](CONTRIBUTING.md) or [talk to the team about research](https://t.me/socialorganizer_bot?start=team_research).

Read the [project docs](docs/README.md). The code is licensed under [AGPL-3.0-or-later](LICENSE). [Report security issues privately](SECURITY.md).
