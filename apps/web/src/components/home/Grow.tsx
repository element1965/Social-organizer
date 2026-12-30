import type { CSSProperties } from 'react';
import { Rich, fill, type Words } from './copy';
import { handshakes } from './simulation';

const MIN = 5;
const MAX = 150;
/** The longest bar: everyone at the fourth handshake when each person knows 150. The scale is by order of magnitude. */
const FULL = Math.log(MAX ** 4);

/** How it works, with the reader's own numbers. */
export function Grow({ words, known, onKnown }: { words: Words; known: number; onKnown: (known: number) => void }) {
  const { copy: { grow }, number, money } = words;
  const { rows, total } = handshakes(known);
  return (
    <section className="home-day home-grow" id="grow" data-part="grow" aria-labelledby="home-grow">
      <div className="home-wrap">
        <div className="how">
          <h2 id="home-grow">{grow.title}</h2>
          {grow.steps.map((step) => <p key={step}><Rich text={step} /></p>)}
        </div>
        <div className="home-card reach">
          <label htmlFor="home-known">{grow.question}</label>
          <output htmlFor="home-known">{number(known)}</output>
          <input id="home-known" type="range" min={MIN} max={MAX} value={known} style={{ '--at': (known - MIN) / (MAX - MIN) } as CSSProperties} onChange={(event) => onKnown(Number(event.target.value))} />
          <p className="assume">{grow.assume}</p>
          <table>
            <thead><tr><th scope="col">{grow.handshakes}</th><th scope="col">{grow.people}</th></tr></thead>
            <tbody>
              {rows.map((people, i) => (
                <tr key={i}>
                  <th scope="row">{grow.rows[i]}</th>
                  <td>{number(people)}<i style={{ '--share': Math.log(people) / FULL } as CSSProperties} aria-hidden="true" /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="total"><span>{grow.total}</span> <b>{number(total)}</b></p>
          <p className="note">{grow.note}</p>
        </div>
        <div className="dollar">
          <p><Rich text={fill(grow.dollar, { one: money(1) })} /></p>
          <p>{grow.reciprocity}</p>
        </div>
        <p className="half"><Rich text={grow.needs} /></p>
        <p className="half"><Rich text={grow.notifications} /></p>
      </div>
    </section>
  );
}
