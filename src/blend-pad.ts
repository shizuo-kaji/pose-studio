import './blend-pad.css';
import { getLocale, tr } from './i18n';
import { blendPolygon, locateBlendWeights, weightsAtBlendPoint } from './algorithms/blend-coordinates';
import type { BlendPoint } from './algorithms/blend-coordinates';

export interface BlendPadPose {
  id: string;
  name: string;
}

let nextPad = 0;

function svg<Tag extends keyof SVGElementTagNameMap>(tag: Tag) {
  return document.createElementNS('http://www.w3.org/2000/svg', tag);
}

function position(element: HTMLElement, point: BlendPoint, halfWidth: number, halfHeight: number) {
  element.style.left = `${50 + 50 * point[0] / halfWidth}%`;
  element.style.top = `${50 + 50 * point[1] / halfHeight}%`;
}

/** Controllable blend map with positive mean value coordinates. */
export class BlendPad {
  private readonly heading = document.createElement('h3');
  private locale = getLocale();
  private percentage = new Intl.NumberFormat(this.locale, { style: 'percent', maximumFractionDigits: 1 });
  private legendPercentage: Intl.NumberFormat;
  private readonly shapeMap: boolean;
  private readonly halfWidth: number;
  private readonly root = document.createElement('div');
  private readonly plot = document.createElement('div');
  private readonly graphic = svg('svg');
  private readonly boundary = svg('polygon');
  private readonly axis = svg('line');
  private readonly strokes = svg('g');
  private readonly nodes = svg('g');
  private readonly handle = document.createElement('button');
  private readonly tooltip = document.createElement('span');
  private readonly help = document.createElement('p');
  private readonly projection = document.createElement('p');
  private readonly summary = document.createElement('span');
  private readonly announcements = document.createElement('span');
  private readonly legend = document.createElement('ol');
  private readonly change: (weights: number[]) => void;
  private poses: readonly BlendPadPose[] = [];
  private vertices: BlendPoint[] = [];
  private spokes: SVGLineElement[] = [];
  private markers: SVGGElement[] = [];
  private poseButtons: HTMLButtonElement[] = [];
  private amounts: HTMLSpanElement[] = [];
  private hovered: number | null = null;
  private focused: number | null = null;
  private weights: readonly number[] = [];
  private point: BlendPoint = [0, 0];
  private halfHeight = 1.23;
  private disabled = false;
  private drag: { id: number; offset: BlendPoint } | null = null;

  constructor(host: HTMLElement, onChange: (weights: number[]) => void, kind: 'poses' | 'shapes' = 'poses') {
    this.change = onChange;
    this.shapeMap = kind === 'shapes';
    this.halfWidth = this.shapeMap ? 1.62 : 1.26;
    this.legendPercentage = new Intl.NumberFormat(this.locale, { style: 'percent', maximumFractionDigits: this.shapeMap ? 1 : 0 });
    const id = `blend-pad-${++nextPad}`;
    const heading = this.heading;
    heading.id = `${id}-title`;
    this.root.className = 'blend-pad';
    this.root.classList.toggle('blend-pad--shapes', this.shapeMap);
    this.root.hidden = true;
    this.root.setAttribute('role', 'group');
    this.root.setAttribute('aria-labelledby', heading.id);
    this.plot.className = 'blend-pad__plot';
    this.graphic.classList.add('blend-pad__graphic');
    this.graphic.setAttribute('aria-hidden', 'true');
    this.graphic.setAttribute('preserveAspectRatio', 'none');
    this.boundary.classList.add('blend-pad__boundary');
    this.axis.classList.add('blend-pad__axis');
    this.axis.setAttribute('x1', '-1');
    this.axis.setAttribute('x2', '1');
    this.graphic.append(this.boundary, this.axis, this.strokes, this.nodes);
    this.handle.className = 'blend-pad__handle';
    this.handle.type = 'button';
    this.handle.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Home');
    this.tooltip.className = 'blend-pad__tooltip';
    this.tooltip.hidden = true;
    this.tooltip.setAttribute('aria-hidden', 'true');
    this.help.className = 'blend-pad__help';
    this.help.id = `${id}-help`;
    this.projection.className = 'blend-pad__projection';
    this.projection.id = `${id}-projection`;
    this.summary.className = this.announcements.className = 'blend-pad__sr-only';
    this.summary.id = `${id}-weights`;
    this.announcements.setAttribute('role', 'status');
    this.legend.className = 'blend-pad__legend';
    this.translate();
    this.plot.append(this.graphic, this.handle, this.tooltip);
    if (this.shapeMap) {
      const details = document.createElement('div');
      details.className = 'blend-pad__detail';
      details.append(heading, this.help, this.projection, this.legend);
      this.root.append(this.plot, details, this.summary, this.announcements);
    } else {
      this.root.append(heading, this.plot, this.help, this.projection, this.legend, this.summary, this.announcements);
    }
    host.append(this.root);

    this.plot.addEventListener('pointerdown', this.startPointer);
    this.plot.addEventListener('pointermove', this.movePointer);
    this.plot.addEventListener('pointerleave', () => this.setVertexHighlight('hovered', null));
    this.plot.addEventListener('pointerup', this.finishPointer);
    this.plot.addEventListener('pointercancel', this.finishPointer);
    this.plot.addEventListener('lostpointercapture', this.finishPointer);
    this.handle.addEventListener('keydown', this.moveKeyboard);
    this.root.addEventListener('keydown', event => {
      if (event.key === 'Escape') this.tooltip.hidden = true;
    });
    this.handle.addEventListener('click', event => {
      if (event.detail === 0 && !this.disabled) this.choose(this.point, true);
    });
  }

  private translate() {
    this.heading.textContent = this.shapeMap ? tr('Shape weights', '形状の重み') : tr('Pose map', 'ポーズマップ');
    this.projection.textContent = this.shapeMap
      ? tr('The dot shows the weighted center. Move it to set new weights.', '点は現在の重みの重心です。点を動かして重みを変更できます。')
      : tr('Slider mix center shown. Move the dot to set new weights.',
        '中空の点はスライダーで指定した重みの重心です。点を動かすと新しい重みに切り替わります。');
    this.legend.setAttribute('aria-label', this.shapeMap ? tr('Shapes on the map', 'マップ上の形状') : tr('Poses on the map', 'マップ上のポーズ'));
    this.announcements.textContent = '';
  }

  update(poses: readonly BlendPadPose[], weights: readonly number[]) {
    if (poses.length !== weights.length) throw new RangeError(this.shapeMap ? 'Every shape must have a weight.' : 'Every pose must have a weight.');
    const localeChanged = this.locale !== getLocale();
    if (localeChanged) {
      this.locale = getLocale();
      this.percentage = new Intl.NumberFormat(this.locale, { style: 'percent', maximumFractionDigits: 1 });
      this.legendPercentage = new Intl.NumberFormat(this.locale, { style: 'percent', maximumFractionDigits: this.shapeMap ? 1 : 0 });
      this.translate();
    }
    if (localeChanged || poses.length !== this.poses.length || poses.some((pose, i) =>
      pose.id !== this.poses[i].id || pose.name !== this.poses[i].name)) {
      this.stopDrag();
      this.poses = poses.map(pose => ({ ...pose }));
      this.rebuild();
    }
    this.root.hidden = poses.length === 0;
    const location = locateBlendWeights(this.vertices, weights);
    this.render(location.point, location.weights, location.exact);
  }

  setDisabled(disabled: boolean) {
    this.disabled = disabled;
    if (disabled) this.stopDrag();
    this.refreshAvailability();
  }

  private refreshAvailability() {
    const interactive = !this.disabled && this.poses.length > 1;
    this.plot.classList.toggle('is-interactive', interactive);
    this.handle.disabled = !interactive;
    for (const button of this.poseButtons) button.disabled = this.disabled;
  }

  private rebuild() {
    const count = this.poses.length;
    this.hovered = this.focused = null;
    this.tooltip.hidden = true;
    this.vertices = blendPolygon(count);
    this.halfHeight = count > 2 ? 1.23 : .34;
    this.plot.classList.toggle('is-dense', count > 16);
    this.plot.classList.toggle('is-polygon', count > 2);
    this.plot.style.aspectRatio = `${2 * this.halfWidth} / ${2 * this.halfHeight}`;
    this.graphic.setAttribute('viewBox', `${-this.halfWidth} ${-this.halfHeight} ${2 * this.halfWidth} ${2 * this.halfHeight}`);
    this.boundary.setAttribute('points', this.vertices.map(vertex => vertex.join(',')).join(' '));
    this.boundary.style.display = count > 2 ? '' : 'none';
    this.axis.style.display = count === 2 ? '' : 'none';
    this.help.textContent = count === 2
      ? tr('Drag or use left and right arrows.', 'ドラッグまたは左右の矢印キーで点を動かします。')
      : tr('Drag or use arrow keys.', 'ドラッグまたは矢印キーで点を動かします。');
    this.help.hidden = this.handle.hidden = count <= 1;
    this.spokes = this.vertices.map(vertex => {
      const line = svg('line');
      line.classList.add('blend-pad__spoke');
      line.setAttribute('x2', String(vertex[0]));
      line.setAttribute('y2', String(vertex[1]));
      return line;
    });
    this.markers = this.vertices.map((vertex, i) => {
      const marker = svg('g');
      marker.classList.add('blend-pad__marker');
      marker.setAttribute('transform', `translate(${vertex[0]} ${vertex[1]})`);
      const circle = svg('circle');
      circle.setAttribute('r', count > 16 ? '.049' : '.09');
      const label = svg('text');
      label.setAttribute('dy', '.34em');
      label.textContent = String(i + 1);
      marker.append(circle, label);
      return marker;
    });
    this.strokes.replaceChildren(...this.spokes);
    this.nodes.replaceChildren(...this.markers);
    this.amounts = [];
    this.poseButtons = this.poses.map((pose, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'blend-pad__pose';
      button.title = pose.name;
      button.setAttribute('aria-label', this.shapeMap
        ? tr(`Shape ${i + 1}, full weight on ${pose.name}`, `形状 ${i + 1}、${pose.name}の重みを100%にする`)
        : tr(`Full weight on ${pose.name}`, `${pose.name}の重みを100%にする`));
      const number = document.createElement('span');
      number.className = 'blend-pad__number';
      number.textContent = String(i + 1);
      const name = document.createElement('span');
      name.className = 'blend-pad__name';
      name.textContent = pose.name;
      const readout = document.createElement('span');
      readout.className = 'blend-pad__amount';
      readout.id = `${this.summary.id}-${i}`;
      const prefix = document.createElement('span');
      prefix.className = 'blend-pad__sr-only';
      prefix.textContent = tr('Current weight ', '現在の重み ');
      const amount = document.createElement('span');
      this.amounts.push(amount);
      readout.append(prefix, amount);
      button.setAttribute('aria-describedby', readout.id);
      button.append(number, name, readout);
      button.addEventListener('click', () => this.choose(this.vertices[i], true));
      button.addEventListener('mouseenter', () => this.setVertexHighlight('hovered', i));
      button.addEventListener('mouseleave', () => this.setVertexHighlight('hovered', null));
      button.addEventListener('focus', () => this.setVertexHighlight('focused', i));
      button.addEventListener('blur', () => this.setVertexHighlight('focused', null));
      return button;
    });
    this.legend.replaceChildren(...this.poseButtons.map(button => {
      const item = document.createElement('li');
      item.append(button);
      return item;
    }));
    this.refreshAvailability();
  }

  private render(point: BlendPoint, weights: readonly number[], exact: boolean) {
    this.point = point;
    this.weights = weights;
    position(this.handle, point, this.halfWidth, this.halfHeight);
    this.plot.classList.toggle('is-projected', !exact);
    this.projection.hidden = exact;
    const label = this.shapeMap
      ? exact ? tr('Shape blend point', '形状の混合点') : tr('Weighted center of the shapes', '形状の重みの重心')
      : exact ? tr('Blend point', '混合点') : tr('Blend point at the center of the slider mix', 'スライダーで指定した重みの重心');
    this.handle.setAttribute('aria-label', label);
    this.handle.setAttribute('aria-describedby',
      [this.help.id, exact ? '' : this.projection.id, this.summary.id].filter(Boolean).join(' '));
    for (let i = 0; i < this.vertices.length; i++) {
      const active = weights[i] >= 1 - 1e-12;
      const spoke = this.spokes[i];
      spoke.setAttribute('x1', String(point[0]));
      spoke.setAttribute('y1', String(point[1]));
      spoke.setAttribute('opacity', String(weights[i] > 0 && exact ? .30 + .46 * weights[i] : 0));
      this.markers[i].classList.toggle('is-active', active);
      this.poseButtons[i].setAttribute('aria-pressed', String(active));
      this.amounts[i].textContent = this.legendPercentage.format(weights[i]);
    }
    this.summary.textContent = this.describe();
  }

  private describe() {
    const values = this.poses.map((pose, i) => ({ name: pose.name, amount: this.weights[i] }))
      .filter(value => value.amount > 0).sort((a, b) => b.amount - a.amount);
    const summary = values.slice(0, 3).map(value => `${value.name} ${this.percentage.format(value.amount)}`).join(tr(', ', '、'));
    const extra = values.length - 3;
    if (extra <= 0) return summary;
    return this.shapeMap
      ? tr(`${summary}, and ${extra} more ${extra === 1 ? 'shape' : 'shapes'}.`, `${summary}、ほか ${extra} 形状`)
      : tr(`${summary}, and ${extra} more ${extra === 1 ? 'pose' : 'poses'}.`, `${summary}、ほか ${extra} ポーズ`);
  }

  private setVertexHighlight(kind: 'hovered' | 'focused', index: number | null) {
    const previous = this[kind];
    if (previous === index) return;
    const highlight = kind === 'hovered' ? 'is-pointed' : 'is-focused';
    if (previous !== null) this.markers[previous]?.classList.remove(highlight);
    if (index !== null) this.markers[index].classList.add(highlight);
    this[kind] = index;
    const current = this.hovered ?? this.focused;
    this.tooltip.hidden = current === null;
    if (current === null) return;
    const [x, y] = this.vertices[current];
    this.tooltip.textContent = this.poses[current].name;
    const edge = this.tooltip.offsetWidth / 2 + 5;
    this.tooltip.style.left = `clamp(${edge}px, ${50 + 50 * x / this.halfWidth}%, calc(100% - ${edge}px))`;
    const top = 50 + 50 * y / this.halfHeight;
    this.tooltip.style.top = `calc(${top}% ${top < 25 ? '+' : '-'} 11px)`;
    this.tooltip.classList.toggle('is-below', top < 25);
  }

  private choose(point: BlendPoint, announce = false) {
    const location = weightsAtBlendPoint(this.vertices, point);
    this.render(location.point, location.weights, true);
    this.change(location.weights);
    if (announce) this.announcements.textContent = this.describe();
  }

  private pointerPoint(event: PointerEvent) {
    const rect = this.plot.getBoundingClientRect();
    const point: BlendPoint = [
      this.halfWidth * (2 * (event.clientX - rect.left) / rect.width - 1),
      this.halfHeight * (2 * (event.clientY - rect.top) / rect.height - 1),
    ];
    const snap = Math.min(.12, 18 * this.halfWidth / rect.width);
    return { point, snap };
  }

  private movePointerTo(event: PointerEvent) {
    if (!this.drag) return;
    const { point, snap } = this.pointerPoint(event);
    const cursor: BlendPoint = [point[0] + this.drag.offset[0], point[1] + this.drag.offset[1]];
    const nearest = this.nearestVertex(cursor, snap);
    this.choose(nearest === null ? cursor : this.vertices[nearest]);
  }

  private nearestVertex(point: BlendPoint, radius: number) {
    let nearest: number | null = null;
    let distance = radius;
    for (let i = 0; i < this.vertices.length; i++) {
      const vertex = this.vertices[i];
      const gap = Math.hypot(vertex[0] - point[0], vertex[1] - point[1]);
      if (gap >= distance) continue;
      distance = gap;
      nearest = i;
    }
    return nearest;
  }

  private startPointer = (event: PointerEvent) => {
    if (this.disabled || this.vertices.length < 2 || this.drag || event.button !== 0) return;
    event.preventDefault();
    const gripping = event.target === this.handle;
    const { point } = this.pointerPoint(event);
    this.drag = { id: event.pointerId, offset: gripping ? [this.point[0] - point[0], this.point[1] - point[1]] : [0, 0] };
    this.setVertexHighlight('hovered', null);
    this.plot.classList.add('is-dragging');
    this.plot.setPointerCapture(event.pointerId);
    this.handle.focus({ preventScroll: true });
    if (!gripping) this.movePointerTo(event);
  };

  private movePointer = (event: PointerEvent) => {
    if (this.drag?.id === event.pointerId) {
      this.movePointerTo(event);
    } else if (!this.drag && event.pointerType !== 'touch') {
      const { point, snap } = this.pointerPoint(event);
      this.setVertexHighlight('hovered', this.nearestVertex(point, snap * 1.2));
    }
  };

  private finishPointer = (event: PointerEvent) => {
    if (this.drag?.id !== event.pointerId) return;
    this.stopDrag();
    if (event.type === 'pointerup') this.announcements.textContent = this.describe();
  };

  private stopDrag() {
    if (!this.drag) return;
    const { id } = this.drag;
    this.drag = null;
    this.plot.classList.remove('is-dragging');
    if (this.plot.hasPointerCapture(id)) this.plot.releasePointerCapture(id);
  }

  private moveKeyboard = (event: KeyboardEvent) => {
    if (this.disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? .14 : .045;
    let point: BlendPoint;
    switch (event.key) {
      case 'Home': point = [0, 0]; break;
      case 'ArrowLeft': point = [this.point[0] - step, this.point[1]]; break;
      case 'ArrowRight': point = [this.point[0] + step, this.point[1]]; break;
      case 'ArrowUp':
        if (this.vertices.length === 2) return;
        point = [this.point[0], this.point[1] - step];
        break;
      case 'ArrowDown':
        if (this.vertices.length === 2) return;
        point = [this.point[0], this.point[1] + step];
        break;
      default: return;
    }
    event.preventDefault();
    this.choose(point, true);
  };
}
