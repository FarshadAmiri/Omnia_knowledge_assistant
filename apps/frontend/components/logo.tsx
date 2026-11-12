import { cn } from "@/lib/utils";

/** OMNIA brand mark — indigo→violet gradient hexagon with an orbit motif. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn("h-7 w-7", className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="omnia-mark-gradient" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop stopColor="#6366F1" />
          <stop offset="1" stopColor="#8B5CF6" />
        </linearGradient>
      </defs>
      <path
        d="M16 2.5L27.5 9v14L16 29.5 4.5 23V9L16 2.5z"
        fill="url(#omnia-mark-gradient)"
        fillOpacity="0.16"
        stroke="url(#omnia-mark-gradient)"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      {/* Orbit ring ("O") */}
      <circle
        cx="16"
        cy="16"
        r="6.4"
        stroke="url(#omnia-mark-gradient)"
        strokeWidth="2.2"
      />
      {/* Orbiting node */}
      <circle cx="21.6" cy="11.4" r="2" fill="url(#omnia-mark-gradient)" />
      <circle cx="16" cy="16" r="1.4" fill="url(#omnia-mark-gradient)" />
    </svg>
  );
}

export function LogoWordmark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <LogoMark />
      <span className="bg-gradient-to-r from-indigo-500 to-violet-500 bg-clip-text text-lg font-bold tracking-tight text-transparent">
        OMNIA
      </span>
    </span>
  );
}
