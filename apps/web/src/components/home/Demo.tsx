import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Chat } from './Chat';
import { Choice } from './parts';
import { fill, type Words } from './copy';
import { GOALS, INTENTIONS, WAVE_HOURS, handshakes, runNeed, type NeedKind } from './simulation';

/** One showing, in ms (the mockup's own timing): a breath, the run, and the result standing until the next one. */
const START = 450;
const RUN = 9550;
const ROUND = 12_000;
const MONTHS = 3;

type Side = 'mine' | 'other';

/**
 * Crowdfunding of Intentions, played with the reader's own network size: from the side of the person with the need,
 * and from the side of someone who hears about it. `onProgress` lets the network behind it show the same moment.
 */
export function Demo({ words, known, still, motion, onProgress }: {
  words: Words;
  known: number;
  still: boolean;
  motion: ReactNode;
  onProgress: (wave: number, part: number) => void;
}) {
  const { copy: { demo, steps }, number, money } = words;
  const [kind, setKind] = useState<NeedKind>('emergency');
  const [side, setSide] = useState<Side>('mine');
  /** Has asked David; then the intention, 0 for "skip". Only on the other side. */
  const [asked, setAsked] = useState(false);
  const [choice, setChoice] = useState<number>();
  const [month, setMonth] = useState(1);
  const [at, setAt] = useState(0);
  const [running, setRunning] = useState(true);
  const [chat, setChat] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const elapsed = useRef(0);
  const inChat = useRef(false);
  inChat.current = chat;

  const mine = side === 'mine';
  const goal = GOALS[kind];
  const all = handshakes(known).total;
  const { moments, waves } = useMemo(() => runNeed(goal, all, mine ? undefined : choice ?? 0), [goal, all, mine, choice]);
  const waiting = !mine && choice === undefined;
  // With reduced motion the numbers do not run: the result stands at once.
  const last = moments.length - 1;
  const shown = waiting ? 0 : still ? last : Math.min(at, last);
  const now = moments[shown]!;
  const done = !waiting && shown === last;

  const restart = () => {
    elapsed.current = 0;
    setAt(0);
    setMonth(1);
    setAsked(false);
    setChoice(undefined);
    setRunning(true);
  };
  // Another network size is another story.
  const size = useRef(all);
  useEffect(() => {
    if (size.current === all) return;
    size.current = all;
    restart();
  });

  // The pressed button goes away; whoever uses a keyboard goes on from what came in its place.
  const notice = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) notice.current?.querySelector<HTMLElement>('[data-next]')?.focus({ preventScroll: true });
    moved.current = false;
  }, [asked, choice]);

  const decide = (sum: number) => {
    moved.current = true;
    elapsed.current = 0;
    setAt(0);
    setChoice(sum);
    setRunning(true);
  };

  const regular = kind === 'regular';
  const count = moments.length;
  useEffect(() => {
    if (!running || still || waiting || !panel.current) return;
    let seen = false;
    let last = 0;
    let handle = 0;
    const tick = (time: number) => {
      elapsed.current += last ? Math.min(time - last, 250) : 0;
      last = time;
      // The result waits for whoever is reading the chat.
      if (inChat.current && elapsed.current > START + RUN) elapsed.current = START + RUN;
      if (elapsed.current >= ROUND) {
        elapsed.current = 0;
        if (regular) setMonth((was) => (was % MONTHS) + 1);
      }
      const share = Math.min(1, Math.max(0, (elapsed.current - START) / RUN));
      setAt(Math.floor(share * (count - 1)));
      handle = requestAnimationFrame(tick);
    };
    const look = () => {
      cancelAnimationFrame(handle);
      last = 0;
      if ((seen || chat) && !document.hidden) handle = requestAnimationFrame(tick);
    };
    const watch = new IntersectionObserver(([entry]) => {
      seen = !!entry?.isIntersecting;
      look();
    }, { threshold: 0.35 });
    watch.observe(panel.current);
    look();
    document.addEventListener('visibilitychange', look);
    return () => {
      cancelAnimationFrame(handle);
      watch.disconnect();
      document.removeEventListener('visibilitychange', look);
    };
  }, [running, still, waiting, count, regular, chat]);

  const told = now.sent / moments[count - 1]!.sent;
  const declared = now.sum / goal;
  useEffect(() => onProgress(told, declared), [onProgress, told, declared]);

  const texts = demo.cases[kind];
  const goalText = money(goal);
  const hours = (now.wave - 1) * WAVE_HOURS;
  const newly = fill(demo.newlyNotified, { count: number(now.told) });
  const status = done
    ? now.sum === goal ? demo.done : fill(demo.everyone, { sum: money(goal - now.sum) })
    : now.people ? demo.chatOpen : waiting ? (asked ? demo.choose : demo.findOutFirst) : '';
  const name = fill(texts.name, { goal: goalText });

  return (
    <section className="home-night home-demo dark" id="demo" data-scene="demo" aria-labelledby="home-demo">
      <div className="home-wrap">
        <div><div className={mine ? 'case mine' : 'case'}>
          <h2 id="home-demo">{demo.title}</h2>
          <p className="lead">{demo.lead}</p>
          <p className="decision">{demo.decision}</p>
          <Choice big value={kind} options={[['emergency', demo.emergency], ['regular', demo.regular]]} onPick={(next) => { setKind(next); restart(); }} />
          {regular ? <p className="monthly">{demo.monthly}</p> : null}
          <p className="sides" id="home-sides">{demo.bothSides}</p>
          <Choice value={side} label={demo.bothSides} options={[['mine', demo.mine], ['other', demo.other]]} onPick={(next) => { setSide(next); restart(); }} />

          {mine ? (
            <div className="told">
              <h3>{name}</h3>
              <p>{fill(texts.story, { goal: goalText })}</p>
            </div>
          ) : (
            <div className="notice" ref={notice}>
              <small>{demo.simulated}</small>
              <h3>{fill(texts.notice, { goal: goalText })}</h3>
              <p className="path">{demo.path}</p>
              <p>{demo.findOut}</p>
              <div aria-live="polite">
                {asked ? <blockquote>{fill(texts.reply, { goal: goalText })}</blockquote> : null}
                {choice === undefined ? null : <p className="receipt" tabIndex={-1} data-next={choice ? undefined : true}>{choice ? fill(demo.recorded, { sum: money(choice) }) : demo.skipped}</p>}
              </div>
              {choice !== undefined ? (
                choice ? <button type="button" className="home-btn primary small" data-next onClick={() => setChat(true)}>{demo.join}</button> : null
              ) : asked ? (
                <div className="sums" role="group" aria-labelledby="home-intention" tabIndex={-1} data-next>
                  <p id="home-intention">{demo.yourIntention}</p>
                  {INTENTIONS.map((sum) => <button key={sum} type="button" onClick={() => decide(sum)}>{money(sum)}</button>)}
                  <button type="button" onClick={() => decide(0)}>{demo.skip}</button>
                </div>
              ) : (
                <div className="first">
                  <button type="button" className="home-btn primary small" onClick={() => { moved.current = true; setAsked(true); }}>{demo.ask}</button>
                  <button type="button" className="home-btn small" onClick={() => decide(0)}>{demo.skip}</button>
                </div>
              )}
            </div>
          )}
          <p className="reached"><a href="#grow">{fill(demo.reach, { sent: number(now.sent), all: number(all) })}</a></p>
          <p className="note">{demo.illustrative}</p>
        </div></div>

        <div className="around">
          <div className="stage" data-stage>{motion}</div>
          <div className="home-card panel" ref={panel}>
            <p className="period">{fill(texts.period, { month: String(month) })}</p>
            <dl className="needed"><dt>{demo.needed}</dt><dd>{goalText}</dd></dl>
            <dl className="declared">
              <dt>{demo.declared}</dt>
              <dd>{money(now.sum)}</dd>
            </dl>
            <div className="bar" style={{ '--share': declared } as CSSProperties} aria-hidden="true"><i /></div>
            <p className="note">{demo.onlyIntentions}</p>
            <dl className="counts">
              <div><dt>{demo.remaining}</dt><dd>{money(goal - now.sum)}</dd></div>
              <div><dt>{demo.notified}</dt><dd>{number(now.sent)}</dd></div>
              <div><dt>{demo.willing}</dt><dd>{number(now.people)}</dd></div>
            </dl>
            <p className="wave">
              {now.wave ? `${hours ? fill(demo.afterHours, { hours: number(hours) }) : demo.atStart} · ${newly}` : mine ? demo.ready : demo.firstSent}
            </p>
            <p className="mixed" id="home-mix">{demo.mix}</p>
            <ul className="mix" aria-labelledby="home-mix">
              {INTENTIONS.map((sum, i) => <li key={sum} className={now.mix[i] ? 'on' : undefined}>{money(sum)} <b>× {number(now.mix[i]!)}</b></li>)}
            </ul>
            <div className="acts">
              {mine && now.people ? <button type="button" className="home-btn primary small" onClick={() => setChat(true)}>{demo.viewChat}</button> : null}
              {waiting || still ? null : <button type="button" className="home-btn small" onClick={() => setRunning((on) => !on)}>{running ? demo.pause : demo.resume}</button>}
            </div>
            <p className="status">{status}</p>
            <details>
              <summary>{demo.history}</summary>
              <ol>
                {waves.slice(0, waiting ? 0 : now.wave).map((wave) => (
                  <li key={wave.hours}>
                    {[fill(demo.hours, { hours: number(wave.hours) }), wave.hours ? fill(demo.inIntentions, { sum: money(wave.sum) }) : '', fill(demo.newlyNotified, { count: number(wave.told) })].filter(Boolean).join(' · ')}
                  </li>
                ))}
              </ol>
            </details>
          </div>
        </div>

        <ol className="steps">
          {steps.items.map((step, i) => (
            <li key={step.title}>
              <small>{`0${i + 1}`}</small>
              <h3>{step.title}</h3>
              <p>{fill(step.text, { one: money(1) })}</p>
            </li>
          ))}
        </ol>
        <p className="summary">{steps.closing}</p>
      </div>
      {chat ? <Chat words={words} kind={kind} mine={mine} people={now.people} title={name} still={still} onClose={() => setChat(false)} /> : null}
    </section>
  );
}
