import { useIsDark } from '../../hooks/useIsDark';

/** The landing's network as a still picture, in the current theme. Decoration: hidden from screen readers. */
export function NetworkPicture({ small = false }: { small?: boolean }) {
  const theme = useIsDark() ? 'dark' : 'light';
  return (
    <div className="site-art" aria-hidden="true">
      <img key={theme} src={`/landing/app/network-${theme}${small ? '-s' : ''}.webp`} alt="" decoding="async" />
    </div>
  );
}
