---
id: 20261118-sources
title: Sources of the pool
tags: [sources]
created: 2026-11-18
updated: 2026-12-16
related: [20261118-open-questions, 20261118-evolution-of-trust, 20261118-causal-chain, 20261118-need-protocol, 20261118-invitational-coordination, 20261118-landing-concepts, 20261118-audiences]
summary: Where every part of this knowledge base came from (Lubalin's research report, three brainstorm chats, Andrei Lubalin's messages, Nicky Case's game, repository documents, the code check), with dates and what is still missing.
---

# Sources of the pool

> Summary: Where every part of this knowledge base came from (Lubalin's research report, three brainstorm chats, Andrei Lubalin's messages, Nicky Case's game, repository documents, the code check), with dates and what is still missing.

## Context

Add a row whenever new material enters the pool, and name the notes it fed. The ChatGPT chats are
private: they are cited by title and date only, without links. Raw chat text is not copied into this
public repository; the notes keep the substance.

## Details

| Source | Date | What it gave | Fed notes |
|---|---|---|---|
| Andrei Lubalin, PhD, *From Human Behaviour to Social Coordination* (report), Zenodo https://zenodo.org/records/21629935; P2P Foundation wiki mirror https://wiki.p2pfoundation.net/From_Human_Behaviour_to_Social_Coordination | July 2026, read 2026-11-18 | The theory: coercive vs invitational interaction, the two mechanisms, the causal sequence, latent connectedness, four conditions of activation, the formal law and its tests, SO as a social utility, MVP results | invitational-coordination, latent-connectedness, autocatalytic-law, principles, claims, what-so-is |
| Lubalin, *Discovery of the Law of Autocatalytic Inevitability*, preprint, Zenodo, doi 10.5281/zenodo.15778286 (https://doi.org/10.5281/zenodo.15778286) | 2025-06-30 | First publication of the law; its abstract presents the law as a consequence of decentralized self-organization through Social Organizer (abstract checked on Zenodo 2026-11-20, full text not read here) | autocatalytic-law |
| EXODUS 2.0, a digital societal innovation (DSI); the [DSI EXODUS 2.0 assistant](https://chatgpt.com/g/g-MXYLLg8W3-dsi-exodus-2-0) (public custom GPT) | README from 2026-08-15 to 2026-11-19; restored 2026-11-20 | The project's frame: Social Organizer is the open-source utility of EXODUS 2.0, direct peer-to-peer coordination of people who are already connected, without a central authority. The assistant answers questions about the theory | what-so-is |
| Backstrom et al., *Four degrees of separation* (2012); Edunov et al., *Three and a half degrees of separation* (2016) | — | Average distance 4.74 links in 2011 and 4.57 in 2016 (3.74 and 3.57 people in between); checked against the Facebook Research post on 2026-11-18 | latent-connectedness, claims |
| Kropotkin (1902), Ostrom (1990), Bauwens et al. (2019) | — | Context the report cites: mutual aid, commons governance, peer production | invitational-coordination |
| ChatGPT chat "Финансирование социальной инновации" ("Financing a social innovation"), private | read 2026-11-18 | Funding frame (its working notes are kept privately, not in this repository); the independence question; the landing concept "The World Is Already Connected" with a ~2-minute video draft | audiences, landing-concepts, how-it-works-video-idea |
| ChatGPT chat "Аналоги лендингов" ("Landing references"), private | read 2026-11-18 | Reference landings (Tanda, Roda, Kiva, Humma, Linear, Lovable); "one situation, three steps" first screen; 45–60 s video | landing-concepts, comparables |
| ChatGPT chat "Запуск через инфлюенсеров" ("Launch through influencers"), private | read 2026-11-18 | Why cold e-mail failed; regions and traditions; ~250 members, 10–15k hypothesis (the pilot plan is kept privately, not in this repository) | audiences |
| Excerpt pasted by the user (the "How It Works" video brief) | 2026-11-18 | Video idea: plot, principle, scope; "mutual offset of obligations is a separate theme". Not part of the "Financing a social innovation" chat; its source chat is unknown | how-it-works-video-idea, user-journey, parked-topics |
| Andrei Lubalin, messages of 2026-11-17 21:03–21:06 | 2026-11-17 | Causal chain from risk sharing to direct cooperation; the €5,000 example; no central arbiter; precision rules; the comparables table (the GoFundMe row was cut off in the paste) | causal-chain, direct-cooperation, trust-archetypes, comparables, claims |
| Nicky Case, *The Evolution of Trust*, https://ncase.me/trust/ (text from github.com/ncase/trust, `words.html`; public domain) | 2017, read 2026-11-18 | The model, numbers, characters, conclusions, teaching method | evolution-of-trust, trust-conditions-in-so, trust-archetypes, `so-trust-lens`, `so-explainer` |
| Robert Axelrod, *The Evolution of Cooperation* | 1984 | The research Case's game is based on (cited, not read here) | evolution-of-trust |
| Inspirer's critique, relayed by the user | 2026-11-11 | Network first; $1 = 1 notification; compare with China's platforms; "risk sharing", never "pool" | what-so-is, principles, vocabulary, comparables |
| Growth decisions of the user | 2026-11-13 | One network; no scheduled messages or extra features | principles, `so-explainer` |
| `docs/release/launch-readiness.md` | 2026-11-10 | The shared dictionary, store texts, open legal questions | vocabulary, claims, audiences |
| [Early glossary (Russian)](../../../archive/glossary_social_organizer.md) | — | The author's earlier framing (Dunbar, six degrees, autocatalytic growth) | what-so-is |
| `SPEC.md` | partly outdated | Original rules; see the "outdated" table in the protocol note | need-protocol |
| Landing and `/how` strings in `packages/i18n/locales/en.json` | 2026-11-18 | Current public copy | what-so-is, vocabulary |
| Code check of `main` at `ad02ee81` (plus the three later Lambertain commits reviewed) | 2026-11-18 | Verified mechanics, numbers, strings, gaps | need-protocol, user-journey, open-questions |
| Gemini draft of a LinkedIn article "Activation of latent connectedness", sent by Andrei Lubalin as matching his understanding (private draft, not in this repository) | 2026-12-16 | Same frame as the report: latent connectedness, referential graph, $1 = 1 notification, shortfall waves, rational benefit, a cold-start threshold of about 10,000 people, direct cooperation next. Factual slips were corrected in the draft (handshake figures, "up to" instead of "exactly", the threshold as an estimate) | latent-connectedness, autocatalytic-law, claims |
| Code check of `release-1` at `addb2c01` | 2026-12-16 | Chat-link rule, amount increase, regular-cycle confirmation, account deletion; release 1 terms | need-protocol, vocabulary, open-questions |
| Andrei Lubalin, "What Can We Do with the Connections We Already Have?" (Substack) | 2026-11-28 | Xiang Hu Bao figures with sources (100 M members, about $4 a year, up to $43,000, 187,000 helped, $4.2 B), TEDxPodgorica, the P2P Foundation report, the trade-union comparison | china-mutual-aid, what-so-is |
| Andrei Lubalin, "How Our Existing Relationships Can Become a Global Network for Peer-to-Peer Mutual Aid and Direct Cooperation" (Substack, final version of the Gemini draft) | 2026-12-16 | The published sequence: relationships become visible (referential graph), Participation gives them a history, that history helps people judge how to share future risks, which makes direct cooperation possible; arvut hadadit as a parallel; next article on initiatives. Uses "referential and reputational graph" and "personal circles" in the author's essay voice | latent-connectedness, direct-cooperation, vocabulary |
| Lubalin's answers on release 1 (private, local/release-1) | 2026-12-17 | Entry only by one-time personal links with two confirmations, 24 h expiry, no connection removal (mute), network screen without money, «Сбор намерений достиг нужной суммы» | need-protocol, vocabulary |

### Missing

- The chat the "How It Works" brief came from.
- The link and transcript of the published video *Direct Mutual Support Through Real Connections*.
- The TEDx talk mentioned in the landing chat (link).

### Names

The theory's author is Andrei Lubalin in English (as on the Zenodo report) and «Андрей Любалин» in Russian (the user, 2026-11-18); never «Лубалин».

## Related
- [Open questions](open-questions.md) — follow-up: what to collect and decide next.
- [The Evolution of Trust](../trust/evolution-of-trust.md) — the research source in detail.
- [The causal chain](../core/causal-chain.md) — the brainstorm's main thesis.
- [The Need protocol](../mechanics/need-protocol.md) — the code check.
- [Invitational coordination](../theory/invitational-coordination.md) — the report in detail.
- [Landing concepts](../packaging/landing-concepts.md), [audiences](../audiences/audiences.md) — what the three chats gave, in detail.
