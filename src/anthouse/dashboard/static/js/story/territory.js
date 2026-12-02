// "My computer" map: the places the agent reached, laid out like a file
// explorer. Every row says which permissions were used there and whether the
// place was inside what the agent said it would touch.
//
//   in purpose   named by an explanation and then touched
//   ordinary     not named, but routine (reading inside the project)
//   beyond       touched although the explanation did not cover it
//   unexplained  notable and nobody was told why
//   not reached  named by an explanation, never touched

import { OPS, flattenTree, formatClock } from '../model.js';
import { opLabel, t } from '../strings.js';
import { el } from '../dom.js';
import { icon } from './icons.js';

const ROOT_ICON = { project: 'folder', home: 'folder', system: 'folder', network: 'globe', command: 'terminal' };
const MAX_ROWS = 400;

export function statusOf(node) {
  if (node.out > 0) return 'beyond';
  if (node.unexplained > 0) return 'unexplained';
  if (node.total === 0) return 'unreached';
  if (node.declared > 0) return 'purpose';
  return 'ordinary';
}

const STATUS_TEXT = {
  beyond: (node) => t('status.beyond.n', { n: node.out }),
  unexplained: (node) => t('status.unexplained.n', { n: node.unexplained }),
  purpose: () => t('status.purpose'),
  ordinary: () => '',
  unreached: () => t('status.unreached'),
};

export function createTerritory(container, { onPick, onToggle }) {
  function row({ node, depth }, expanded, picked, rootLabel) {
    const hasChildren = node.children.length > 0;
    const open = expanded.has(node.id);
    const status = statusOf(node);
    const isPicked = picked !== null && picked.root === node.root && picked.rel === node.rel;
    const kind = node.isRoot
      ? ROOT_ICON[node.root]
      : node.root === 'network'
        ? 'globe'
        : node.root === 'command'
          ? 'terminal'
          : hasChildren
            ? 'folder'
            : 'file';

    const name = el('span', { class: 'place-name' }, [
      hasChildren
        ? el('button', {
            type: 'button',
            class: 'twist',
            'aria-label': open ? t('tree.collapse') : t('tree.expand'),
            text: open ? '▾' : '▸',
            on: {
              click: (event) => {
                event.stopPropagation();
                onToggle(node.id);
              },
            },
          })
        : el('span', { class: 'twist-gap' }),
      icon(kind, 16),
      el('span', { class: 'place-label', text: node.isRoot ? rootLabel[node.root] : node.name, title: node.rel }),
    ]);
    name.style.setProperty('padding-left', `${depth * 16}px`);

    return el(
      'li',
      {
        class: `place is-${status}${node.isRoot ? ' is-root' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-selected': String(isPicked),
        'aria-expanded': hasChildren ? String(open) : null,
        on: {
          click: () => onPick(isPicked ? null : { root: node.root, rel: node.rel }),
          keydown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onPick(isPicked ? null : { root: node.root, rel: node.rel });
            }
          },
        },
      },
      [
        name,
        // One fixed slot per permission, so columns line up down the tree.
        el(
          'span',
          { class: 'perm-cells' },
          OPS.map((op) =>
            el('span', {
              class: node.ops[op] > 0 ? `cell cell-${op}` : 'cell is-off',
              text: node.ops[op] > 0 ? opLabel(op) : '',
              title: node.ops[op] > 0 ? t('map.times', { op: opLabel(op), n: node.ops[op] }) : null,
            }),
          ),
        ),
        el('span', { class: 'last', text: node.last > 0 ? formatClock(node.last).slice(0, 5) : '' }),
        el('span', { class: `status status-${status}`, text: STATUS_TEXT[status](node) }),
      ],
    );
  }

  return {
    render({ roots, expanded, picked, rootLabel }) {
      if (roots.length === 0) {
        container.replaceChildren(el('p', { class: 'empty', text: t('map.empty') }));
        return;
      }
      const rows = flattenTree(roots, expanded);
      container.replaceChildren(
        el('div', { class: 'place-head', 'aria-hidden': 'true' }, [
          el('span', { text: t('map.head.place') }),
          el('span', { class: 'perm-cells' }, OPS.map((op) => el('span', { class: 'cell is-head', text: opLabel(op) }))),
          el('span', { class: 'last', text: t('map.head.last') }),
          el('span', { class: 'status', text: t('head.compare') }),
        ]),
        el('ul', { class: 'places', role: 'tree', 'aria-label': t('map.aria') }, rows.slice(0, MAX_ROWS).map((r) => row(r, expanded, picked, rootLabel))),
        ...(rows.length > MAX_ROWS ? [el('p', { class: 'note', text: t('map.overflow', { n: rows.length - MAX_ROWS }) })] : []),
      );
    },
  };
}

// How much of each permission was used, and how much of that went beyond.
export function permissionSummary(observations) {
  return OPS.map((op) => {
    const mine = observations.filter((o) => o.op === op);
    const places = new Set(mine.map((o) => `${o.root}:${o.rel}`));
    const beyond = new Set(mine.filter((o) => o.verdict !== 'in_scope').map((o) => `${o.root}:${o.rel}`));
    return { op, places: places.size, beyond: beyond.size };
  });
}
