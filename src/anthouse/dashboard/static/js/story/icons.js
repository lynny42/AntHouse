// A tiny local icon set (24x24, stroked). Drawn here so the page needs no
// icon font or outside request.

export const ICON_PATHS = {
  file: 'M7 3h7l4 4v14H7z M14 3v4h4',
  folder: 'M3 6h6l2 2h10v11H3z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c3.2 3 3.2 15 0 18 M12 3c-3.2 3-3.2 15 0 18',
  terminal: 'M3 5h18v14H3z M7 10l3 2-3 2 M12.5 14H16',
  more: 'M7 12v.1M12 12v.1M17 12v.1',
  agent: 'M6 9h12v9H6z M12 9V5.5 M12 4.2v.1 M9.5 13v.1 M14.5 13v.1 M3.5 12.5v3 M20.5 12.5v3',
  alert: 'M12 4l9 16H3z M12 10v4.5 M12 17.2v.1',
  question: 'M9.2 9.3a2.9 2.9 0 1 1 4.3 2.5c-1 .6-1.5 1.2-1.5 2.4 M12 17.4v.1',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  play: 'M8 5.5v13l11-6.5z',
  pause: 'M8 5.5v13 M16 5.5v13',
};

const NS = 'http://www.w3.org/2000/svg';

export function icon(name, size = 20) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICON_PATHS[name]);
  svg.append(path);
  return svg;
}
