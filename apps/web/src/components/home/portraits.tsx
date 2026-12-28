import you from './icons/person-0.webp';
import first from './icons/person-1.webp';
import second from './icons/person-2.webp';
import third from './icons/person-3.webp';
import fourth from './icons/person-4.webp';

/** The five people of the opening's chain: you first, then four handshakes. Generated portraits, nobody real. */
const PEOPLE = [you, first, second, third, fourth] as const;

export function Portrait({ who }: { who: number }) {
  return <img className="home-portrait" src={PEOPLE[who]} alt="" width={64} height={64} draggable={false} />;
}
