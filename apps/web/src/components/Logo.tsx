interface LogoProps {
  size?: number;
  className?: string;
}

export function Logo({ size = 80, className = '' }: LogoProps) {
  // The logo is white on transparent, we use it as a mask to apply color via className.
  // logo.webp is logo.png pixel for pixel, half the size; the PNG stays for old pages, scripts and other sites.
  return (
    <div
      className={className}
      style={{
        width: size,
        height: size * 0.71,
        backgroundColor: 'currentColor',
        WebkitMaskImage: 'url(/logo.webp)',
        WebkitMaskSize: 'contain',
        WebkitMaskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskImage: 'url(/logo.webp)',
        maskSize: 'contain',
        maskRepeat: 'no-repeat',
        maskPosition: 'center',
      }}
    />
  );
}
