// Counts view: how much happened when, stacked by verdict. Brushing a span
// narrows every other view to it (the same counts -> details -> list drill-down
// forensic timeline viewers use).

import { VERDICTS, buildBuckets, formatClock } from '../model.js';
import { num, t, verdictLabel } from '../strings.js';
import { el, verdictKey } from '../dom.js';

const d3 = globalThis.d3;
const HEIGHT = 150;
const MARGIN = { top: 10, right: 14, bottom: 22, left: 34 };
const MAX_BAR = 24;
const GAP = 2;
const RADIUS = 4;

// A bar segment with a rounded data-end only when it is the top of its stack.
function segmentPath(x, y, w, h, rounded) {
  const r = rounded ? Math.min(RADIUS, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}a${r},${r} 0 0 1 ${r},${-r}H${x + w - r}a${r},${r} 0 0 1 ${r},${r}V${y + h}Z`;
}

export function createHistogram(container, legendNode, { onRange, tooltip }) {
  const svg = d3.select(container).append('svg').attr('role', 'img');
  const grid = svg.append('g');
  const bars = svg.append('g');
  const hover = svg.append('rect').attr('class', 'hover-band').attr('visibility', 'hidden');
  const axis = svg.append('g');
  const brushLayer = svg.append('g');
  let latest = null;
  let geometry = null;

  // Drawn with the chart, so it follows the language.
  function drawLegend() {
    legendNode.replaceChildren(
      ...[...VERDICTS].reverse().map((v) =>
        el('span', { class: 'legend-item' }, [verdictKey(v), el('span', { text: verdictLabel(v) })]),
      ),
    );
  }

  const brush = d3.brushX().on('end', (event) => {
    if (!event.sourceEvent || !geometry) return; // ignore our own programmatic moves
    onRange(event.selection ? event.selection.map((px) => +geometry.x.invert(px)) : null);
  });

  function bucketAt(px) {
    if (!geometry) return null;
    const t = +geometry.x.invert(px);
    return geometry.buckets.find((b) => t >= b.t0 && t < b.t1) ?? null;
  }

  svg.on('pointermove', (event) => {
    const [px] = d3.pointer(event);
    const bucket = bucketAt(px);
    if (!bucket || bucket.total === 0) {
      hover.attr('visibility', 'hidden');
      tooltip.hide();
      return;
    }
    hover
      .attr('visibility', 'visible')
      .attr('x', geometry.x(bucket.t0))
      .attr('width', geometry.x(bucket.t1) - geometry.x(bucket.t0))
      .attr('y', MARGIN.top)
      .attr('height', HEIGHT - MARGIN.top - MARGIN.bottom);
    tooltip.show(
      [
        el('div', { class: 'tip-title', text: `${formatClock(bucket.t0)} – ${formatClock(bucket.t1)}` }),
        ...[...VERDICTS]
          .reverse()
          .filter((v) => bucket[v] > 0)
          .map((v) =>
            el('div', { class: 'tip-row' }, [
              verdictKey(v),
              el('span', { text: `${verdictLabel(v)} ${num(bucket[v])}` }),
            ]),
          ),
      ],
      event.clientX,
      event.clientY,
    );
  });
  svg.on('pointerleave', () => {
    hover.attr('visibility', 'hidden');
    tooltip.hide();
  });

  function draw() {
    if (!latest) return;
    const width = container.clientWidth;
    if (width < 80) return;
    const { observations, extent, range } = latest;
    const { buckets, start, end } = buildBuckets(observations, extent, Math.max(12, Math.floor(width / 18)));
    const x = d3.scaleTime().domain([start, end]).range([MARGIN.left, width - MARGIN.right]);
    const peak = d3.max(buckets, (b) => b.total) || 1;
    const y = d3.scaleLinear().domain([0, peak]).nice(3).range([HEIGHT - MARGIN.bottom, MARGIN.top]);
    geometry = { x, buckets };

    const total = observations.length;
    svg
      .attr('viewBox', `0 0 ${width} ${HEIGHT}`)
      .attr('aria-label', t('an.hist.aria', { n: num(total) }));

    const yTicks = y.ticks(3).filter(Number.isInteger);
    grid
      .selectAll('line')
      .data(yTicks)
      .join('line')
      .attr('class', (d) => (d === 0 ? 'baseline' : 'gridline'))
      .attr('x1', MARGIN.left)
      .attr('x2', width - MARGIN.right)
      .attr('y1', (d) => y(d) + 0.5)
      .attr('y2', (d) => y(d) + 0.5);

    const segments = [];
    for (const b of buckets) {
      const slot = x(b.t1) - x(b.t0);
      const w = Math.max(2, Math.min(MAX_BAR, slot - GAP));
      const left = x(b.t0) + (slot - w) / 2;
      const present = VERDICTS.filter((v) => b[v] > 0);
      let base = 0;
      present.forEach((v, i) => {
        const top = y(base + b[v]);
        const bottom = y(base) - (i > 0 ? GAP : 0); // surface gap between stacked segments
        base += b[v];
        segments.push({
          key: `${b.t0}:${v}`,
          verdict: v,
          d: segmentPath(left, top, w, Math.max(1, bottom - top), i === present.length - 1),
        });
      });
    }
    bars
      .selectAll('path')
      .data(segments, (d) => d.key)
      .join('path')
      .attr('class', (d) => `seg-${d.verdict}`)
      .attr('d', (d) => d.d);

    const xTicks = x.ticks(Math.max(2, Math.floor(width / 110)));
    const labels = [
      ...yTicks.map((d) => ({ key: `y${d}`, x: MARGIN.left - 6, y: y(d) + 4, anchor: 'end', text: num(d) })),
      ...xTicks.map((d) => ({ key: `x${+d}`, x: x(d), y: HEIGHT - 6, anchor: 'middle', text: formatClock(+d) })),
    ];
    axis
      .selectAll('text')
      .data(labels, (d) => d.key)
      .join('text')
      .attr('class', 'tick-label')
      .attr('x', (d) => d.x)
      .attr('y', (d) => d.y)
      .attr('text-anchor', (d) => d.anchor)
      .text((d) => d.text);

    brush.extent([
      [MARGIN.left, MARGIN.top],
      [width - MARGIN.right, HEIGHT - MARGIN.bottom],
    ]);
    brushLayer.call(brush);
    brushLayer.call(brush.move, range ? range.map((t) => x(t)) : null);
  }

  new ResizeObserver(draw).observe(container);

  return {
    render(next) {
      latest = next;
      drawLegend();
      draw();
    },
  };
}
