const shapes = {
  shuffle: '<path d="M3 6h2c5.8 0 7.2 12 13 12h3m-3-3 3 3-3 3M3 18h2c2 0 3.3-1.2 4.9-3.6M14.1 9.6C15.7 7.2 17 6 19 6h2m-3-3 3 3-3 3"/>',
  synth: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 11v8m4-8v8m4-8v8m4-8v8M2 10h20M6 7.5h.01M9 7.5h.01M16 7.5h2"/>',
  groove: '<path d="M3 16v-5m4.5 9V4M12 16V8m4.5 11V5m4.5 9v-4" stroke-width="2.4"/>',
  bolt: '<path d="m13.5 2-10 12h7l-1 8 11-13h-8L14 2z" fill="currentColor" stroke-width="1.4"/>',
  cross: '<path d="M2 7h20M2 17h20" stroke-width="1.35"/><g fill="currentColor" stroke="none"><circle cx="3" cy="7" r="2.5"/><circle cx="12" cy="7" r="2.5"/><circle cx="21" cy="7" r="2.5"/><circle cx="3" cy="17" r="2.2"/><circle cx="9" cy="17" r="2.2"/><circle cx="15" cy="17" r="2.2"/><circle cx="21" cy="17" r="2.2"/></g>',
  down: '<path d="m6 9 6 6 6-6" stroke-width="2.4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9a2.8 2.8 0 0 1 5.5.5c0 2.3-2.8 2.6-2.8 4.1M12 16.8h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.8h.01"/>',
  upload: '<path d="M12 15V3m-5 5 5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  metronome: '<path d="M8 10.5 10 3h4l2 7.5M6.5 14.5 5 21h14l-1.5-6.5M12 16l7-11M9 17h6"/>',
  sliders: '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
  rewind: '<path d="M5.8 5v14" stroke-width="2.4"/><path d="M19 5.7a.9.9 0 0 0-1.4-.8L8 11.25a.9.9 0 0 0 0 1.5l9.6 6.35a.9.9 0 0 0 1.4-.8Z" stroke="none" fill="currentColor"/>',
  play: '<path d="M6.5 4.45c0-1.3 1.29-2.01 2.4-1.37l12.03 7.55a1.61 1.61 0 0 1 0 2.74L8.9 20.92c-1.11.64-2.4-.07-2.4-1.37Z" stroke="none" fill="currentColor"/>',
  pause: '<g fill="currentColor" stroke="none"><rect x="5.1" y="4" width="5" height="16" rx="1.5"/><rect x="13.9" y="4" width="5" height="16" rx="1.5"/></g>',
  repeat: '<path d="m15 2.8 3 3-3 3M3 13V10a4.2 4.2 0 0 1 4.2-4.2H18M9 21.2l-3-3 3-3M21 11v3a4.2 4.2 0 0 1-4.2 4.2H6"/>',
  wave: '<path d="M2.5 11v2m4.75-7v12M12 3v18m4.75-13v8m4.75-6v4" stroke-width="2.3"/>',
  volume: '<path d="M3 9h4l5-4v14l-5-4H3zM15.8 8.5a5 5 0 0 1 0 7M18.5 5.8a8.8 8.8 0 0 1 0 12.4"/>',
  muted: '<path d="M3 9h4l5-4v14l-5-4H3zM16 9.5l5 5m0-5-5 5"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>',
  right: '<path d="m9.5 6 6 6-6 6"/>',
  reset: '<path d="M3 4v5.5h5.5M3.4 9.3a8.5 8.5 0 1 1 1 7.4"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2.3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v1.5"/>',
  keyboard: '<rect x="1.9" y="5" width="20.2" height="14" rx="2.5"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 15.5h8"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  file: '<path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10l-7-7Zm0 0v7h7M8 15v1m3-4v6m3-4v2"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  pin: '<path d="M5 21V4a10 10 0 0 1 7 0 9 9 0 0 0 7 0v10a9 9 0 0 1-7 0 10 10 0 0 0-7 0"/>'
};

export function icon(name) {
  return '<svg class="glyph" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + shapes[name] + '</svg>';
}
export function mountIcons() {
  for (const el of document.querySelectorAll('i[data-icon]')) el.outerHTML = icon(el.dataset.icon);
}
