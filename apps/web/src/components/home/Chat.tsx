import { useEffect, useRef, useState } from 'react';
import type { NeedKind } from './simulation';
import { fill, type Words } from './copy';
import type { Line } from './copy/en';

/** How long a message stands before the next one: the time to read it (the mockup's own rhythm). */
const wait = (shown: number, text: string) => {
  // A Chinese, Japanese or Korean character says as much as two or three letters.
  const length = text.length + (text.match(/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/g)?.length ?? 0) * 1.5;
  return shown < 7 ? Math.max(1650, length * 32) : Math.max(2400, length * 43);
};

/** The example's group chat: the messages come in one by one. `mine`: the reader is the one with the need. */
export function Chat({ words, kind, mine, people, title, still, onClose }: {
  words: Words;
  kind: NeedKind;
  mine: boolean;
  people: number;
  title: string;
  still: boolean;
  onClose: () => void;
}) {
  const { copy: { chat }, money, plural } = words;
  const lines: Line[] = kind === 'regular'
    ? [chat.incomeStart, ...chat.transfer, ...chat.income]
    : [chat.surgeryStart, ...chat.transfer, ...chat.surgery];
  const dialog = useRef<HTMLDialogElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(still ? lines.length : 1);
  /** Off while the reader looks at earlier messages. */
  const follow = useRef(true);
  const top = useRef(0);
  const over = shown === lines.length;
  const last = lines[shown - 1]![1];

  useEffect(() => {
    const box = dialog.current;
    if (box && !box.open) box.showModal();
  }, []);
  useEffect(() => {
    if (over) return;
    const timer = window.setTimeout(() => setShown((count) => count + 1), wait(shown, last));
    return () => clearTimeout(timer);
  }, [over, shown, last]);
  useEffect(() => {
    if (!still && follow.current) feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: 'smooth' });
  }, [shown, still]);

  const replay = () => {
    follow.current = true;
    setShown(1);
  };
  const onScroll = () => {
    const { scrollTop, scrollHeight, clientHeight } = feed.current!;
    // The page's own smooth scrolling only ever goes down.
    if (scrollTop < top.current) follow.current = false;
    if (scrollHeight - clientHeight - scrollTop < 24) follow.current = true;
    top.current = scrollTop;
  };
  const name = (who: Line[0]) => (mine && who === 'David' ? chat.you : chat.names[who]);

  return (
    <dialog className="home-chat dark" ref={dialog} aria-labelledby="home-chat" onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className="inside">
        <header>
          <small>{chat.title}</small>
          <button type="button" className="home-round" aria-label={chat.close} title={chat.close} onClick={() => dialog.current?.close()}>
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
          </button>
          <h3 id="home-chat">{title}</h3>
          <p>{plural(mine ? chat.membersWithYou : chat.membersWithDavid, people)}</p>
        </header>
        <div className="pinned">
          <b>{chat.pinned} · {name('David')}</b>
          <p>{chat.thanks}</p>
          <p className="ways"><bdi dir="ltr">Visa · •••• 4821</bdi><bdi dir="ltr">USDT (TRC20) · TX7…9kP</bdi></p>
        </div>
        <div className="feed" ref={feed} role="log" tabIndex={0} aria-label={chat.feed} onScroll={onScroll}>
          {lines.slice(0, shown).map(([who, text], i) => (
            <article key={i} className={who === 'David' ? 'author' : undefined} data-name={who}>
              {lines[i - 1]?.[0] === who ? null : <b>{name(who)}</b>}
              {fill(text, { ten: money(10) })}
            </article>
          ))}
          {over && !still ? <button type="button" className="home-btn small" onClick={replay}>{chat.replay}</button> : null}
        </div>
        <footer>
          <p>{mine ? chat.noteMine : chat.noteDavid}</p>
        </footer>
      </div>
    </dialog>
  );
}
