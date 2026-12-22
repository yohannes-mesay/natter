const PATHS = {
  pages: "M12 6.5C10.5 5 8 4.5 4 4.5v13c4 0 6.5.5 8 2 1.5-1.5 4-2 8-2v-13c-4 0-6.5.5-8 2ZM12 6.5v13",
  plus: "M12 5v14M5 12h14",
  quote: "M9.5 7H7a2 2 0 0 0-2 2v3.5h4.5V7Zm0 5.5c0 2-1 3.5-3.5 4M19 7h-2.5a2 2 0 0 0-2 2v3.5H19V7Zm0 5.5c0 2-1 3.5-3.5 4",
  lock: "M7.5 11V8a4.5 4.5 0 0 1 9 0v3M6 11h12a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V12a1 1 0 0 1 1-1ZM12 15v2",
  sliders: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  trash: "M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 11v5M13.5 11v5",
  download: "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14",
  back: "M15 5l-7 7 7 7",
  search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12ZM20 20l-4.2-4.2",
  restore: "M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5",
  shuffle: "M4 7h3.5c4 0 5 10 9 10H20M4 17h3.5c1.4 0 2.4-1.2 3.3-2.6M20 7h-3.5c-1.4 0-2.4 1.2-3.3 2.6M18 5l2 2-2 2M18 15l2 2-2 2",
  backspace: "M9 6h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5-6 5-6ZM12 10l4 4M16 10l-4 4",
  fingerprint: "M6.5 10.5a5.5 5.5 0 0 1 11 0M5 14c0-1 .2-2 .5-2.8M18.5 11.2c.3.9.5 1.8.5 2.8 0 2.5-.8 4.5-2 6M9 19c.8-1.3 1.3-3 1.3-5a1.7 1.7 0 0 1 3.4 0c0 2.2.5 4 1.5 5.5M7.5 17.5C8 16.6 8.3 15.4 8.3 14M12 14c0 2 .3 3.8 1 5",
  check: "M5 12.5l4.5 4.5L19 7.5",
  x: "M6 6l12 12M18 6 6 18",
  enter: "M19 6v5a3 3 0 0 1-3 3H6M10 10l-4 4 4 4",
  pen: "M15.5 5.5l3 3M4.5 19.5l1-4L16 5a2.1 2.1 0 0 1 3 3L8.5 18.5l-4 1Z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, ...rest }: { name: IconName } & React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
