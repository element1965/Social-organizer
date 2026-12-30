import type { ReactNode } from 'react';
import { GITHUB_URL } from '../site/SiteHeader';
import flag from './icons/flag-ua.svg?inline';
import { Out } from './parts';
import { Rich, type Words } from './copy';

/** The people behind the project; only the roles and the word for a website are translated. */
const TEAM = [
  { id: 'lubalin', name: 'Andrei Lubalin, PhD', links: [['ORCID', 'https://orcid.org/0009-0001-7295-9603'], ['LinkedIn', 'https://www.linkedin.com/in/andrei-lubalin-59532917/'], ['GitHub', 'https://github.com/element1965']] },
  { id: 'solovey', name: 'Nikita Solovey', links: [['website', 'https://www.lambertain.site'], ['Telegram', 'https://t.me/LazyIncomeAI'], ['GitHub @Lambertain', 'https://github.com/Lambertain']] },
  { id: 'tvardovsky', name: 'Sviatoslav Tvardovsky', links: [['LinkedIn', 'https://www.linkedin.com/in/tvardovsky/'], ['GitHub', 'https://github.com/Tvardovsky']] },
] as const;

/** Rules, limits and questions, on the light ground. */
export function Rules({ words }: { words: Words }) {
  const { rules, never, faq } = words.copy;
  return (
    <div className="home-day home-rules">
      <section className="home-wrap" id="rules" data-part="rules" aria-labelledby="home-rules">
        <h2 id="home-rules">{rules.title}</h2>
        <div><p>{rules.text}</p><p className="strong">{rules.strong}</p></div>
      </section>
      <section className="home-wrap" data-part="never" aria-labelledby="home-never">
        <h2 id="home-never">{never.title}</h2>
        <div>
          <ul>{never.items.map((item) => <li key={item}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9M14.5 5.5l-9 9" /></svg>{item}</li>)}</ul>
          <p>{never.text}</p>
        </div>
      </section>
      <section className="home-wrap" id="faq" data-part="faq" aria-labelledby="home-faq">
        <h2 id="home-faq">{faq.title}</h2>
        <div className="questions">
          {faq.items.map(({ q, a }) => (
            <details key={q}>
              <summary>{q}<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg></summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}

/** The way in, and where the principle comes from. */
export function Closing({ words, ways, code }: { words: Words; ways: ReactNode; code: ReactNode }) {
  const { closing, china } = words.copy;
  return (
    <div className="home-night home-closing dark" data-scene="start" id="start">
      <section className="home-wrap way-in" data-part="start" aria-labelledby="home-start">
        <div data-words>
          <h2 id="home-start" tabIndex={-1}>{closing.title}{words.gap}<em>{closing.titleAccent}</em></h2>
          {ways}
        </div>
        <div className="stage" data-stage>{code}</div>
      </section>
      <section className="home-wrap china" id="history" data-part="history" aria-labelledby="home-china">
        <h2 id="home-china">{china.title}</h2>
        <ul>
          {china.facts.map(({ value, text }, i) => (
            <li key={value}>
              <b><bdi dir={/\p{L}/u.test(value) ? undefined : 'ltr'}>{value}</bdi></b> {text}
              {i ? null : <> <Out href="https://www.caixinglobal.com/2022-01-15/in-depth-how-chinas-health-care-mutual-aid-industry-folded-in-just-three-years-101830427.html">{china.proof}</Out></>}
            </li>
          ))}
        </ul>
        <p className="note"><Rich text={china.rate} link={(text) => <Out href="https://www.federalreserve.gov/releases/g5a/20200102/">{text}</Out>} /></p>
        <p className="lead">{china.text}</p>
      </section>
    </div>
  );
}

/** The project and the people: the foot of the page, on the same night. */
export function Project({ words, legal }: { words: Words; legal: ReactNode }) {
  const { project } = words.copy;
  return (
    <footer className="home-night home-closing dark" data-part="team">
      <div className="home-wrap project">
        <div className="about">
          <p className="lead">{project.note}</p>
          <nav aria-label={project.links.label}>
            <Out href={GITHUB_URL}>{project.links.github}</Out>
            <Out href="https://doi.org/10.5281/zenodo.25363971">{project.links.theory}</Out>
            <Out href="https://www.youtube.com/watch?v=4T8omBLrbbM">{project.links.tedx}</Out>
            <Out href="https://www.youtube.com/watch?v=_SfMMubn87I">{project.links.how}</Out>
          </nav>
        </div>
        <section className="team" id="team" aria-labelledby="home-team">
          <h2 id="home-team">{project.team}</h2>
          <ul>
            {TEAM.map(({ id, name, links }) => (
              <li key={id}>
                <h3 lang="en">{name}</h3>
                <p>{project.roles[id]}</p>
                <p className="links">{links.map(([label, href]) => <Out key={href} href={href}>{label === 'website' ? project.website : label}</Out>)}</p>
              </li>
            ))}
          </ul>
        </section>
        <div className="last">
          <p className="origin"><img src={flag} alt="" width={27} height={18} />{project.origin}</p>
          {legal}
        </div>
      </div>
    </footer>
  );
}
