import you from './icons/person-0.svg?inline';
import first from './icons/person-1.svg?inline';
import second from './icons/person-2.svg?inline';
import third from './icons/person-3.svg?inline';
import fourth from './icons/person-4.svg?inline';

/** The five people of the opening's chain, as drawn in the author's mockup: you first, then four handshakes. */
const PEOPLE = [you, first, second, third, fourth] as const;

export function Portrait({ who }: { who: number }) {
  return <img className="home-portrait" src={PEOPLE[who]} alt="" width={64} height={64} draggable={false} />;
}
