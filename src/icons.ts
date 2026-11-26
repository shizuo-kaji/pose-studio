const paths: Record<string, string> = {
  move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3"/>',
  rotate: '<path d="M5 8a8 8 0 1 1-1 7M5 3v5h5"/><circle cx="12" cy="12" r="1.5"/>',
  scale: '<path d="m5 19 6-6m3-3 5-5m-5 0h5v5"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1"/>',
  polygon: '<path d="m12 3 9 7-3 10H6L3 10l9-7Zm0 0-2 10 8 7M3 10l7 3 11-3"/><circle cx="10" cy="13" r="2" fill="currentColor"/>',
  difference: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-8 9 8 4.5 8-4.5M4 16l8 4.5 8-4.5"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M5 15v5h14v-5"/>',
  download: '<path d="M12 4v12m-5-5 5 5 5-5M5 16v4h14v-4"/>',
  deform: '<path d="m7 6 10 2-2 10L5 16 7 6Z"/><circle cx="7" cy="6" r="2"/><circle cx="17" cy="8" r="2"/><circle cx="15" cy="18" r="2"/><circle cx="5" cy="16" r="2"/>',
  interpolate: '<path d="M6 17c5 0 7-10 12-10"/><circle cx="4" cy="17" r="2"/><circle cx="20" cy="7" r="2"/><path d="M11 15h2m-1-1v2"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  orbit: '<circle cx="12" cy="12" r="4"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(-30 12 12)"/>',
  mouse: '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 7v4"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9v9m-8-13.5 8 4.5 8-4.5"/>',
  wire: '<path d="m12 3 9 16H3L12 3Zm0 0v16m-4.5-8h9"/>',
  focus: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pin: '<path d="m16 3 5 5-3 1-3 3v4h-2l-2-2-6 6m3-9-2-2V7h4l3-3 1-3 2 2Z"/>',
  trash: '<path d="M4 7h16m-14 0 1 13h10l1-13M9 7V4h6v3m-5 4v5m4-5v5"/>',
  undo: '<path d="m9 5-5 5 5 5m-5-5h10a5 5 0 0 1 5 5v3"/>',
  redo: '<path d="m15 5 5 5-5 5m5-5H10a5 5 0 0 0-5 5v3"/>',
  reset: '<path d="M4 11a8 8 0 1 1 2.3 6.6M4 11V5m0 6h6"/>',
  play: '<path d="m9 5 11 7-11 7V5Z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M9 5v14m6-14v14" stroke-width="3"/>',
  keyframe: '<path d="m12 4 8 8-8 8-8-8 8-8Z"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
  file: '<path d="M6 3h8l4 4v14H6V3Zm8 0v5h4M9 14h6m-6 3h5"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
};

export function icon(name: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? ''}</svg>`;
}
