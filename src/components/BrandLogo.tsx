interface BrandLogoProps {
  variant?: 'header' | 'splash';
  className?: string;
}

export function BrandLogo({ variant = 'header', className = '' }: BrandLogoProps) {
  const sizeClass =
    variant === 'splash'
      ? 'text-[clamp(2.5rem,11vw,3.4rem)]'
      : 'text-[26px]';

  return (
    <span
      className={`inline-flex max-w-full items-baseline font-black leading-none tracking-[-0.045em] select-none ${sizeClass} ${className}`}
      aria-label="frenemy"
    >
      <span className="text-[#0D0D0F]">fren</span>
      <span className="-ml-[0.015em] text-[#C81E2B]">emy</span>
    </span>
  );
}
