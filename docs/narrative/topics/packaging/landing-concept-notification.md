---
id: 20261130-landing-concept-notification
title: Landing concept "One notification" (rejected)
tags: [packaging]
created: 2026-11-30
updated: 2026-11-30
related: [20261118-landing-concept-flock, 20261118-landing-concept-lights, 20261118-landing-concepts, 20261118-core-message, 20261118-need-protocol]
summary: A replacement for the flock landing, proposed on 2026-11-30 because the network and the app were still hard to understand — the picture becomes the mechanism itself (a 2D map of handshake rings with you in the middle), one Telegram message about Maria's Need drives six scenes in which the visitor bets, asks Oleg and names an amount, and a separate "Experiment" block gives partners facts, the hypothesis and what is measured.
---

# Landing concept "One notification" (rejected)

> Summary: A replacement for the flock landing, proposed on 2026-11-30 because the network and the app were still hard to understand — the picture becomes the mechanism itself (a 2D map of handshake rings with you in the middle), one Telegram message about Maria's Need drives six scenes in which the visitor bets, asks Oleg and names an amount, and a separate "Experiment" block gives partners facts, the hypothesis and what is measured.

## Context

On 2026-11-30 the owner said the landing still explains the network and the app badly and asked for one
strong concept, shown as shareable presentations, built later with impeccable on orginizer.com.
Status: **rejected by the owner on 2026-11-30**: too much text, dot diagrams and named characters; a completely new idea is needed. Not built into `apps/web`. The prototype and the deck are private
artifacts; working files are in `local/media/concept-7/` (git-excluded).

## Details

### Why the live page does not explain (checked on a 390 px phone)

- The starlings carry no "you", no handshake distance and no chain, so "nearest first" and "you know Oleg,
  Oleg knows Maria" exist only in nine text cards over a decorative sky.
- The metaphor has to be translated back to people before the product starts.
- The visitor never acts: no prediction, no decision; the role flip is one sentence.
- Partners get one block: no line between facts and the hypothesis.

### The idea

Every metaphor tried so far needed translating. The one picture that explains SO without translation is
its own rule: the amount of a Need sets how many people hear about it, nearest first, and you see the
chain to the author. The page is one story around one Telegram message from the bot (Maria lost her job,
300 $ short of the rent) and answers the questions it raises in the order a person asks them: who are
these people, why did it reach me, what can I do, what happens next, why care now. The network still
comes first (hero and scene 1), as the inspirer requires.

### Scenes

| Scene | The visitor does | The map shows | We say (RU) |
|---|---|---|---|
| Hero | arrives | "Вы" in the centre, six names, rings | «Мир теснее, чем кажется.» В Social Organizer собираются люди, которые знают друг друга лично… |
| Network | taps «Добавить знакомых» | rings fill: 6, 42, 258 (no further than three handshakes) | «Сначала вы добавляете тех, кого знаете лично» |
| Message | bets: «Всем в сети» / «Не больше 300» / «Только её знакомым» | the map re-centres on Maria; the wave runs ring by ring from her | Сумма потребности задаёт, сколько людей о ней узнают… Вы среди них: вы знаете Олега, а Олег знает Марию |
| Decision | «Олег · спросить о подробностях», then «Не сейчас» / 1 / 5 / 15 $ | the chain Вы · Олег · Мария | «Каждый решает сам»; «Это намерение: вы только сообщаете, сколько готовы дать…» |
| A little from many | watches | participants light up; 250 of 300 $; the 12-hour wave reaches new people for the shortfall | Деньги люди передают Марии сами… labelled «Пример» |
| You | watches | the wave starts from you | «Завтра на месте Марии можете оказаться вы.» Сеть собирают заранее |

Then real app screens, how to start, an **Experiment** block for partners (facts: 4.57 handshakes,
working open app with the live count, no judges or ratings and the circle review on complaints;
hypothesis: growth sustains itself if each new person adds more than one new person on average, which the
experiment is to test; what to measure, with the Zenodo report; a 30-person community model with one slider; four ways to join:
community, telling others, research or code, donors and partners writing to the team; the «Дальше» line), and the FAQ with its denials.

### Review and corrections

A Fable 5.2 adversarial review (2026-11-30) scored a cold read of the storyboard 3.5/5 against 3/5 for the
live copy and found that the first prototype taught wrong things. Fixed in the prototype: the wave is drawn
from Maria (it had looked as if it passed through you); the meter stops short and shows the 12-hour wave
(it had always reached 300 of 300); "one person per dollar" removed (core message §13 misreading);
app strings used («Не сейчас», «Олег · спросить о подробностях», presets 1/5/15); the intention line is
visible without a tap; the growth line is stated as a testable hypothesis.

### Open decisions (owner)

1. Drop the starlings from the landing; keep the dusk palette and update the design North Star.
2. A flat explanatory map on the landing, the 3D graph only as the app's own screen.
3. Bot strings before launch: «300 $» instead of «300 USD», «Человек из вашей сети» instead of «Участник
   вашей сети» (vocabulary §11); a localised push with name and amount.
4. The Experiment block on the main page (as in the prototype) or a separate page; whether its «Донорам и партнёрам» line fits "the site does not ask for money".
5. The live «Как растёт сеть» slider (the 30+ acquaintances model) is replaced by a 30-person community model: keep the replacement or bring the slider back.

Plan B (cheaper, from the review): cut the two starling beats from the live page, open on the app graph,
add the bet and the amount tap. Faster, but the map still would not show the wave from Maria.

### Next, after a decision

The five-person test of core message §12 on both the prototype and the live page; port into `apps/web`
with impeccable (build, polish, audit, a cheap Android check); English as its own text, then 28 languages
through the existing translation pipeline; a 40-second vertical video recorded from the same scenes.

## Related
- [The flock landing](landing-concept-flock.md) — replaces: the live concept.
- [The lights concept](landing-concept-lights.md) — overlaps: same skeleton (two layers, a decision, a role flip); this one drops footage and decoration.
- [Brainstorm concepts](landing-concepts.md) — overlaps: concept A's scenes around the graph.
- [Core message](../core/core-message.md) — source: copy and the five-question test.
- [Need protocol](../mechanics/need-protocol.md) — evidence: up to N people, nearest first, 12-hour waves, closing.
