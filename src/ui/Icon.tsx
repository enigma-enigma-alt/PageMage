/** Small inline icon set (stroke icons drawn for PageMage). */
const PATHS: Record<string, string> = {
  open: 'M3 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1H7.5a2 2 0 0 0-1.9 1.4L3 18zM3 18l2.6-7.6A2 2 0 0 1 7.5 9H21l-2.7 8.1a2 2 0 0 1-1.9 1.4H4z',
  save: 'M5 3h11l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 1-2zM8 3v5h7V3M7 21v-7h10v7',
  new: 'M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM14 2v5h5M12 11v6M9 14h6',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  select: 'M5 3l14 8-6 2-2 6z',
  text: 'M5 5h14M12 5v14M9 19h6',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  highlight: 'M9 11l-5 5v4h4l5-5M14 4l6 6-7 7-6-6z',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4M5 21h14',
  strike: 'M5 12h14M16 7a4 4 0 0 0-4-3c-3 0-4 2-4 3.5M8 17a4 4 0 0 0 4 3c3 0 4-2 4-3.5',
  pen: 'M3 21c3-1 5-3 7-6l8-8a2.1 2.1 0 0 0-3-3l-8 8c-3 2-5 4-6 7zM14 5l3 3',
  rect: 'M4 6h16v12H4z',
  ellipse: 'M12 5c5 0 9 3.1 9 7s-4 7-9 7-9-3.1-9-7 4-7 9-7z',
  line: 'M5 19 19 5',
  arrow: 'M5 19 19 5M10 5h9v9',
  note: 'M5 4h14v12l-4 4H5zM15 20v-4h4M8 9h8M8 13h5',
  stamp: 'M9 4h6v6l3 3v3H6v-3l3-3zM5 20h14',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 1 0 0-.01',
  sign: 'M3 17c2-4 4-6 5-6s0 5 2 5 3-6 5-6 1 4 3 4 2-1 3-2M3 21h18',
  redact: 'M4 6h16v5H4zM4 15h10v3H4z',
  form: 'M4 5h16v14H4zM8 9h8M8 13h4M15 13h1',
  checkbox: 'M5 5h14v14H5zM8 12l3 3 5-6',
  radio: 'M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  dropdown: 'M4 7h16v10H4zM14 11l2 2 2-2',
  ocr: 'M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M8 10h8M8 14h5',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5zM12 15v2',
  unlock: 'M7 11V8a5 5 0 0 1 9.6-2M5 11h14v10H5zM12 15v2',
  rotate: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
  rotateLeft: 'M4 11a8 8 0 1 1 2.3 5.7M4 5v6h6',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  insert: 'M6 2h8l5 5v13H6zM12 10v7M8.5 13.5h7',
  extract: 'M6 2h8l5 5v13H6zM12 17v-7M9 13l3-3 3 3',
  split: 'M4 4h7v16H4zM13 4h7v16h-7',
  merge: 'M4 4h6v7H4zM14 4h6v7h-6zM7 11v3h10v-3M12 14v6',
  convert: 'M4 7h13l-3-3M20 17H7l3 3',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4M11 8v6M8 11h6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4M8 11h6',
  fitWidth: 'M4 5v14M20 5v14M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3',
  fitPage: 'M6 3h12v18H6zM9 9h6v6H9z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  settings:
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.5',
  menu: 'M4 7h16M4 12h16M4 17h16',
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
  italic: 'M14 5h-4M14 19h-4M13 5l-2 14',
  alignLeft: 'M4 6h16M4 10h10M4 14h16M4 18h10',
  alignCenter: 'M4 6h16M7 10h10M4 14h16M7 18h10',
  alignRight: 'M4 6h16M10 10h10M4 14h16M10 18h10',
  alignJustify: 'M4 6h16M4 10h16M4 14h16M4 18h16',
  bullets: 'M9 6h11M9 12h11M9 18h11M4.5 6v.01M4.5 12v.01M4.5 18v.01',
  numbers: 'M10 6h10M10 12h10M10 18h10M4 5l1.5-1v5M4 14h3l-3 4h3',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  pageBreak: 'M5 4v5h14V4M5 20v-5h14v5M3 12h3M9 12h2M13 12h2M18 12h3',
  indent: 'M4 6h16M10 10h10M10 14h10M4 18h16M4 9l3 3-3 3',
  outdent: 'M4 6h16M10 10h10M10 14h10M4 18h16M7 9l-3 3 3 3',
  print: 'M7 8V4h10v4M5 8h14a1 1 0 0 1 1 1v7h-3v4H7v-4H4V9a1 1 0 0 1 1-1zM9 16h6',
  palette: 'M4 5h16v14H4zM8 10l2 2-2 2M12 14h4',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  header: 'M4 4h16v5H4zM4 13h16M4 17h10',
  pageSetup: 'M6 3h12v18H6zM9 7h6M9 11h6M9 15h3',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V12M14 11.5V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7l-2-3.3a1.5 1.5 0 0 1 2.5-1.6L8 15',
  color: 'M12 3l7 12a7 7 0 1 1-14 0z',
  clear: 'M5 19h14M8 15l9-9-3-3-9 9 3 3zM5 12l7 7',
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, title }: { name: string; title?: string }) {
  const d = PATHS[name] ?? PATHS.info;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title ? <title>{title}</title> : null}
      <path d={d} />
    </svg>
  );
}
