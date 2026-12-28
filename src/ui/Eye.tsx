export function SeenIcon({label}: {label?: string}) {
  return (
    <svg className="eye seen" viewBox="0 0 24 24" {...(label ? {role: 'img', 'aria-label': label} : {'aria-hidden': true})} focusable="false">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function UnseenIcon() {
  return (
    <svg className="eye unseen" viewBox="0 0 24 24" aria-hidden focusable="false">
      <path d="M10.7 5.1A9.9 9.9 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.2 3" />
      <path d="M6.6 6.6C3.6 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      <path d="M2 2l20 20" />
    </svg>
  );
}
