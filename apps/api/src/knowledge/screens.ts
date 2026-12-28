import { WEB_APP_URL, TELEGRAM_BOT_USERNAME } from '../deployment.js';
export const SCREEN_GUIDE = `
APP SCREENS GUIDE:

The signed-in app has four tabs on a phone: Network / Сеть (/), Need / Потребность (/ask), Add / Добавить (/add), Profile / Профиль (/me). A wide screen uses the same destinations in a sidebar and adds People / Люди. Guests see the public site at / and the explainer at /how. Old addresses redirect: /dashboard, /network, /notifications, /welcome, /arvut, /matches, /skills, /needs → /; /create → /ask; /settings → /me; /faq → /me/help; /onboarding → /intro; /profile/:userId → /person/:id.

NETWORK / СЕТЬ (/)
Signed-in home. A 3D graph of the network (three rings of handshakes) and a feed of Needs and acquaintance events. The header counts people in the network; this tab shows people, not intention amounts. Three rows (1st, 2nd, 3rd handshake) with their counts open People for that ring; "4th–6th: ~N" above them is a rounded count of the farther people, who are never named. On a phone, pull the feed down or tap the graph to open it full screen: the three counts stay as one small row above "Events" / «События», which brings the feed back. Search opens People. "Example" / «Пример» has a slider for 1 to 150 people in the first handshake. A dot shows your actual count and a mark sits at 50. The slider models the first three handshakes without predicting actual growth. The screen shows how many people are in your network and what share of the people in your first handshake have not invited anyone yet. For fewer than 10 people in your first handshake, you see a count such as "5 of 9". From 10 people on, you see a percentage. If everyone has invited someone, this figure and the reminder button are hidden. "Remind them" / «Напомнить им» sends each of them one reminder through their own channel, at most once in 7 days per sender and per recipient, and never to someone who muted the sender. While a request waits, the screen shows who has to confirm it. Invite opens Add.

PEOPLE / ЛЮДИ (/people, /people/1, /people/2, /people/3)
People of one ring, with search and a switch that shows or hides that ring on the graph.
- Ring 1: people in your first handshake. People added in the last week sit under Recent, together with incoming acquaintance requests (confirm in a sheet; both sides must agree). A request nobody confirms within 24 hours expires and disappears.
- Rings 2 and 3: people further along the chain. Each row shows the path ("via A → B").
A row opens Person. A pending request opens the acquaintance sheet instead.

PERSON (/person/:id)
One person. Avatar, name, online (last seen under 5 minutes) or last seen, and the handshake path when they are outside your first handshake.
- Ring 1: a private nickname (used across the network, people, and Needs), contacts, and a mute switch ("Mute this person" / «Отключить уведомления от этого человека»): the handshake stays. You stop getting notifications about their Needs and reminders from them. A confirmed handshake cannot be removed.
- Further out: "We are acquainted" sends a direct request; the other person confirms it within 24 hours. If it expires unanswered, the same request can be sent again after 7 days, or sooner through a new one-time link or QR from that person. Phone and contacts are visible in the first handshake; to people notified about an open Need of that person; and between the author and a participant of the same Need, also after it is closed. Otherwise the page says they are hidden. Who a person knows is open to everyone signed in. Instagram on a phone copies the name instead of opening the app.
- An open Need of theirs can be opened from here. Activity shows two numbers to everyone signed in: notifications received (Needs the person was told about) and Participations (closed Needs they took part in and did not withdraw from). The Participations open as a list: whose Need, its type, when it closed, who else took part; a sum only for the author and the participants of that Need. The list of notifications is private. A label identifies someone outside your network.

NEED / ПОТРЕБНОСТЬ (/ask)
The form for reporting a Need (the old /create address opens this). One time, or every 28 days (participants confirm the amount each cycle; a reminder goes out 3 days before). Amount in whole dollars, minimum 10. A link to the participants' chat (https) is required — any messenger. Social Organizer records the signal; it does not accept, transfer or hold money.
The amount field shows "Your network’s intentions" (the same figure as on the Network tab and Profile), and the line "N people can see it" counts the same people: everyone up to the 6th handshake, whom the Need reaches in waves, nearest first.
You can report a Need once you have enough people in your first handshake and in your network. Until then the screen shows what is still missing and points to Add. A person has one open Need of each type. Their own open Needs are above the form, past ones below it. "Report a Need" / «Сообщить о потребности» sends it; what opens is the Need (потребность): "Your Need" / «Ваша потребность».

ADD / ДОБАВИТЬ (/add, /add/qr, /add/scan)
Invite links are one-time (${new URL(WEB_APP_URL).host}/i/…): every share or copy makes a new link for one person, and once someone has used it, it is spent. There is no permanent or editable link. The meeting QR changes every minute. Whoever opens a link or scans the QR and taps Confirm sends a request; the link's owner confirms it (two confirmations), within 24 hours, or it expires. Incoming people wait here to be confirmed. A card shows how many more people you need in your first handshake and in your network to report a Need.

NEED (/collection/:id)
One Need. Author, one time or every 28 days, handshake path, reported Participation against the amount needed, and the participants' chat.
States:
- Open (ACTIVE). Anyone in reach can report Participation ("Report Participation" / «Сообщить об участии») with a whole-dollar amount (minimum 1 $). The field suggests their intention. The stage line shows Amount → Chat → Closed. Participation is a voluntary intention, not a payment.
- Intentions have reached the amount needed (BLOCKED): reported Participation covers the amount needed. No new Participation. It does not mean anything was handed over.
- New cycle: a Need's next 28 days (every 28 days). Current participants confirm the amount (waiting / confirmed). Confirming does not change the total already reported.
- Closed (CLOSED or CANCELLED): past, the page stays for good. The author finds it on the Need tab under Past, a participant in Profile → Activity. It shows how it went: when it started, the waves with how many people were told (not for Needs closed before the app kept them), the finished cycles of a regular Need, the number of participants and the total against the amount, when it closed. The author can remove the link of the participants' chat from a closed Need; nothing else changes. The author can close an open Need and mark from whom they received money ("Mark as received" / «Отметить полученное»): that is the author's own mark, Social Organizer does not see or verify transfers. A participant can withdraw ("Withdraw Participation" / «Отозвать участие»). The author can set a missing amount and share a public link (/sos/:id). A visitor from that link sees the Need; if they know the author in person, they can press "Send a request" / «Отправить заявку», and only when the author confirms it do they join each other’s first handshake. Nothing connects on opening the link.

PROFILE / ПРОФИЛЬ (/me)
- Account card → Account (/me/account): photo, name, member since. Contacts: the sign-in e-mail is private until a switch shows it. There is no switch that hides contacts, one rule holds for everybody (see the person page). Connect Telegram, for an account that signed in another way, opens the bot with a link code and does not show the digits. Delete account is at the bottom of Account.
- Participation: "Network intentions" is the sum of intentions named by people up to the 6th handshake. The Network tab and Need screen use the same reference figure. My intention (/me/stake) is the amount the person is ready to name when someone they know reports a Need. The app fills it in when they report Participation, and they can name a different amount or clear it. Activity (/me/history) has two lists. Notifications: every Need the person was told about, from whom, through which handshakes, when, opened or not; only the person sees it. Participations: closed Needs they took part in, with the ones still open on top. The person's own Needs, open and past, are on the Need tab.
- Settings: theme Auto / Light / Dark. Notifications (the notifications channel): cycles (a reminder 3 days before a cycle and again on the day), sounds, and push when the device supports it. The row reads All, Some, or Off. Larger text. Language.
- More: Help (/me/help), About, Sign out.
- Admins only: Broadcast (/me/broadcast), Statistics (/me/stats), and Support inbox (/support).

HELP (/me/help)
FAQ (/me/help/faq), the assistant (/me/help/assistant), How it works (/how), "Show the tips again" / «Показать подсказки ещё раз» (starts the guide on the home screen), and the community chat. "Write to support" on someone else's Need and on another person's page opens a short form; the message reaches the team with a link to that Need or person. It has no effect on the Need or the person. The assistant is this chat, not a floating button.

ACCOUNT DELETION
Inside the account: Profile → Account, at the bottom, Delete account, then confirm. It is immediate and cannot be undone. Gone: profile, photo, phone, e-mail, contacts, sign-in methods, connections and invites, the person's open Needs and their part in open Needs, notifications, push, settings, and assistant chats. People in the network see "Deleted user" with no personal data. Past Needs of other people keep the amounts without the name.
An account that is not used is deleted automatically after 2 years.
Someone who cannot sign in writes to @${TELEGRAM_BOT_USERNAME} with the e-mail or username they used. That deletion is manual, within 30 days. The public page /delete-account explains the same steps.

LOGIN (/login)
One screen for new and existing people: Google, Apple, Telegram (automatic inside the Mini App; on the site, the Telegram button or the bot), or an e-mail code (6 digits, resend after 60 seconds). No password. If the e-mail already belongs to an account, the screen asks for an e-mail code first.

GUIDE (tips over the real screens)
A newcomer's first visit to the home screen starts a short guide: the screen dims, one element is lit, and a small card explains it. "Next" moves on, some steps ask for a tap on the lit element, "Skip", Esc or Back ends it. With an empty network it shows you, the "Example" card, Need, the first invitation, the one-time link and My QR. After the first confirmed acquaintance it shows the 1st handshake, the full network, the three handshakes, who connects you to a person, events, My intention and Add. Each part starts by itself once per account; Help → "Show the tips again" replays the one that fits the network now. /intro and /onboarding open the home screen with the guide. A new account without a name is asked for it first (/seed). A newcomer who came by a public Need link goes to the Need first and gets the guide on reaching the home screen.

INVITE (/invite/:token)
Opens from a one-time invite link in the sender's language, unless the visitor has chosen a language. A signed-in person taps Confirm, which sends a request; the sender confirms it within 24 hours. For a guest, the token waits through sign-in and is used after. A link someone else used shows "already used"; the person's own link after their request expired shows "this link has expired, ask for a new one". Each link is made for one person on Add.
`;
