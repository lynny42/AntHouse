// Path tree: where the agent went. Each row carries compact activity flags
// (one fixed slot per operation kind) and counts of the events that need a
// look, so trouble is visible without opening anything.

import { flattenTree } from '../model.js';
import { num, rootLabel, t, verdictLabel } from '../strings.js';
import { el, opFlags, verdictKey } from '../dom.js';

const MAX_ROWS = 600;
const INDENT = 16;

export function createTree(container, { onSelectPath, onToggle }) {
  function row({ node, depth }, expanded, selected) {
    const hasChildren = node.children.length > 0;
    const open = expanded.has(node.id);
    const isSelected = selected !== null && selected.root === node.root && selected.rel === node.rel;
    const label = node.isRoot ? rootLabel(node.root) : node.name;

    const caret = hasChildren
      ? el('button', {
          type: 'button',
          class: 'caret',
          'aria-label': open ? t('tree.collapse') : t('tree.expand'),
          text: open ? '▼' : '▶',
          on: {
            click: (event) => {
              event.stopPropagation();
              onToggle(node.id);
            },
          },
        })
      : el('span', { class: 'caret-spacer' });

    const name = el('span', { class: 'tree-name' }, [
      caret,
      el('span', { class: 'tree-label', text: label, title: node.isRoot ? label : node.rel }),
      node.expectedOnly && el('span', { class: 'tag', text: t('an.tree.expectedOnly') }),
    ]);
    name.style.setProperty('padding-left', `${depth * INDENT}px`);

    const badges = el('span', { class: 'badges' }, [
      node.out > 0 &&
        el('span', { class: 'badge', title: t('an.tree.badge', { label: verdictLabel('out_of_scope'), n: node.out }) }, [
          verdictKey('out_of_scope'),
          el('span', { text: num(node.out) }),
        ]),
      node.unexplained > 0 &&
        el('span', { class: 'badge', title: t('an.tree.badge', { label: verdictLabel('unexplained'), n: node.unexplained }) }, [
          verdictKey('unexplained'),
          el('span', { text: num(node.unexplained) }),
        ]),
    ]);

    const classes = ['tree-row'];
    if (node.isRoot) classes.push('is-root');
    if (node.expectedOnly) classes.push('is-expected-only');

    return el(
      'div',
      {
        class: classes.join(' '),
        role: 'treeitem',
        tabindex: '0',
        'aria-level': depth + 1,
        'aria-selected': isSelected ? 'true' : 'false',
        'aria-expanded': hasChildren ? String(open) : null,
        on: {
          click: () => onSelectPath(isSelected ? null : { root: node.root, rel: node.rel }),
          keydown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onSelectPath(isSelected ? null : { root: node.root, rel: node.rel });
            } else if (hasChildren && ((event.key === 'ArrowRight' && !open) || (event.key === 'ArrowLeft' && open))) {
              event.preventDefault();
              onToggle(node.id);
            }
          },
        },
      },
      [
        name,
        node.total > 0 ? opFlags(node.ops) : el('span'),
        el('span', { class: 'count', text: node.total > 0 ? num(node.total) : '' }),
        badges,
      ],
    );
  }

  return {
    render({ roots, expanded, selected }) {
      if (roots.length === 0) {
        container.replaceChildren(el('p', { class: 'empty', text: t('an.tree.empty') }));
        return;
      }
      const rows = flattenTree(roots, expanded);
      const head = el('div', { class: 'tree-head', 'aria-hidden': 'true' }, [
        el('span', { text: t('an.tree.head.path') }),
        el('span', { text: t('an.tree.head.ops') }),
        el('span', { class: 'count', text: t('an.tree.head.count') }),
        el('span', { class: 'count', text: t('an.tree.head.flagged') }),
      ]);
      const body = el(
        'div',
        { role: 'tree', 'aria-label': t('an.tree.title') },
        rows.slice(0, MAX_ROWS).map((r) => row(r, expanded, selected)),
      );
      const more =
        rows.length > MAX_ROWS &&
        el('p', { class: 'empty', text: t('an.tree.overflow', { n: num(rows.length - MAX_ROWS) }) });
      container.replaceChildren(head, body, ...(more ? [more] : []));
    },
  };
}
