// Icon geometry from Lucide (ISC), https://lucide.dev/license
const paths = {
  square: '<rect x="3" y="3" width="18" height="18" rx="2"/>',
  columns: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>',
  scan: '<path d="M4 7V5a1 1 0 0 1 1-1h2m10 0h2a1 1 0 0 1 1 1v2m0 10v2a1 1 0 0 1-1 1h-2m-10 0H5a1 1 0 0 1-1-1v-2"/><circle cx="12" cy="12" r="3"/>',
  focus: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  play: '<path d="m9 5 11 7-11 7V5z"/>',
  pause: '<rect x="7" y="5" width="3" height="14" rx="1"/><rect x="14" y="5" width="3" height="14" rx="1"/>',
  skipBack: '<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/>',
  skipForward: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
  volumeOff: '<path d="M11 5 6 9H3v6h3l5 4V5Zm6 4 5 6m0-6-5 6"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4V5Zm5 3a5 5 0 0 1 0 8m3-11a9 9 0 0 1 0 14"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3m-5 13h3a2 2 0 0 0 2-2v-3M8 21H5a2 2 0 0 1-2-2v-3"/>',
  minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3m13-5v3a2 2 0 0 0 2 2h3m-5 13v-3a2 2 0 0 1 2-2h3M8 21v-3a2 2 0 0 0-2-2H3"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5M3 12a9 3 0 0 0 18 0"/>',
  activity: '<path d="M22 12h-4l-3 8-6-16-3 8H2"/>',
  brain: '<path d="M12 18V5m0 1a3 3 0 0 0-5.6-1.5A4 4 0 0 0 4 11a4 4 0 0 0 2.5 7A3 3 0 0 0 12 18Zm0 0a3 3 0 0 0 5.6 1.5A4 4 0 0 0 20 13a4 4 0 0 0-2.5-7A3 3 0 0 0 12 6ZM6.5 10a3 3 0 0 0 3 3m5 0a3 3 0 0 0 3-3"/>',
  film: '<rect x="2" y="2" width="20" height="20" rx="2.18"/><path d="M7 2v20M17 2v20M2 12h20M2 7h5m-5 10h5M17 7h5m-5 10h5"/>',
  arrowUpRight: '<path d="M7 17 17 7M7 7h10v10"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7M19 12H5"/>',
};

export function paintIcon(element, name = element.dataset.icon) {
  element.dataset.icon = name;
  element.setAttribute('aria-hidden', 'true');
  element.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}
