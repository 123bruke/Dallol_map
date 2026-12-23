interface PinIconProps {
  size?: number
  className?: string
}

export default function PinIcon({ size = 20, className }: PinIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 2.5a6.5 6.5 0 0 0-6.5 6.5c0 4.9 6.5 12.5 6.5 12.5s6.5-7.6 6.5-12.5A6.5 6.5 0 0 0 12 2.5Z"
        fill="currentColor"
      />
      <circle cx="12" cy="9" r="2.4" fill="var(--pin-hole, #ffffff)" />
    </svg>
  )
}
