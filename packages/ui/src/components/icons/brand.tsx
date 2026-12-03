import type { IconSvgProps } from "./type";

export const BrandIcon: React.FC<IconSvgProps> = ({
  size = 16,
  width,
  height,
  ...props
}) => {
  return (
    <svg
      fill="none"
      stroke="currentColor"
      strokeWidth="14"
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 256 256"
      width={width || size}
      height={height || size}
      aria-hidden="true"
      {...props}
    >
      <rect x="36" y="48" width="184" height="160" rx="36" />
      <circle cx="96" cy="120" r="12" fill="currentColor" stroke="none" />
      <circle cx="160" cy="120" r="12" fill="currentColor" stroke="none" />
      <path d="M96 164c18 14 46 14 64 0" />
      <path d="M128 20v28" />
    </svg>
  );
};

export default BrandIcon;
