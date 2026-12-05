export function EightForgeLogo({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* Authentic EightForge figure-eight infinity emblem — self-contained fills (no DOM gradient ID collisions or SSR useId drift) */}
      <path
        d="M5.5 16c0-3.15 2.55-5.7 5.7-5.7 2.15 0 3.72 1.12 4.8 2.38 1.08-1.26 2.65-2.38 4.8-2.38 3.15 0 5.7 2.55 5.7 5.7s-2.55 5.7-5.7 5.7c-2.15 0-3.72-1.12-4.8-2.38-1.08 1.26-2.65 2.38-4.8 2.38-3.15 0-5.7-2.55-5.7-5.7Zm5.7-3.05a3.05 3.05 0 1 0 0 6.1c1.28 0 2.38-.78 3.22-1.88L15.32 16l-.9-1.17c-.84-1.1-1.94-1.88-3.22-1.88Zm9.6 6.1a3.05 3.05 0 1 0 0-6.1c-1.28 0-2.38.78-3.22 1.88L16.68 16l.9 1.17c.84 1.1 1.94 1.88 3.22 1.88Z"
        fill="#8B5CFF"
      />
      <path
        d="M20.8 10.3c3.15 0 5.7 2.55 5.7 5.7s-2.55 5.7-5.7 5.7c-1.92 0-3.36-.92-4.42-2.02l1.64-1.78c.74.74 1.62 1.15 2.78 1.15a3.05 3.05 0 1 0 0-6.1c-1.16 0-2.04.41-2.78 1.15l-1.64-1.78c1.06-1.1 2.5-2.02 4.42-2.02Z"
        fill="#B594FF"
        fillOpacity="0.65"
      />
    </svg>
  );
}

export function EightForgeWordmark() {
  return (
    <div className="flex items-center gap-2.5">
      <EightForgeLogo size={28} />
      <span className="ef-display text-[14px] font-bold tracking-tight text-[var(--ef-text-primary)]">
        EightForge
      </span>
    </div>
  );
}
