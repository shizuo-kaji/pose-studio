import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignParticleClouds, defaultParticleCount, maxParticleCount, ParticleTransport, sampleParticles } from '../src/algorithms/optimal-transport.ts';

function sortedPoints(positions) {
  return Array.from({ length: positions.length / 3 }, (_, index) =>
    Array.from(positions.slice(3 * index, 3 * index + 3)).join(',')).sort();
}

function displacementCost(a, b) {
  return a.reduce((sum, value, i) => sum + (value - b[i]) ** 2, 0);
}

test('surface particles are stratified by face area and independent of winding or index order', () => {
  const vertices = Float64Array.of(
    0, 0, 4, 1, 0, 4, 0, 1, 4,
    10, 0, -3, 13, 0, -3, 10, 1, -3,
  );
  const samples = sampleParticles(vertices, Uint32Array.of(0, 1, 2, 3, 4, 5), 64);
  const reordered = sampleParticles(vertices, Uint32Array.of(4, 3, 5, 2, 1, 0), 64);
  assert.deepEqual(samples, reordered);
  assert.equal(samples.length / 3, 64);
  let small = 0;
  for (let i = 0; i < samples.length; i += 3) {
    const [x, y, z] = samples.slice(i, i + 3);
    if (x < 10) {
      small++;
      assert.ok(x >= 0 && y >= 0 && x + y <= 1 + 1e-12);
      assert.ok(Math.abs(z - 4) < 1e-12);
    } else {
      assert.ok(y >= 0 && (x - 10) / 3 + y <= 1 + 1e-12);
      assert.ok(Math.abs(z + 3) < 1e-12);
    }
  }
  assert.equal(small, 16);
});

test('raw cloud sampling is deterministic under reordering and degenerate faces fall back to points', () => {
  const first = Float64Array.of(1, 2, 0, -1, -2, 0, 3, 3, 3, 1, -2, 0);
  const second = Float64Array.of(1, -2, 0, 3, 3, 3, -1, -2, 0, 1, 2, 0);
  assert.deepEqual(sampleParticles(first, undefined, 9), sampleParticles(second, undefined, 9));
  assert.deepEqual(sampleParticles(first, Uint32Array.of(0, 0, 1), 9), sampleParticles(first, undefined, 9));
  assert.equal(sampleParticles(first).length / 3, defaultParticleCount);
  assert.throws(() => sampleParticles(first, Uint32Array.of(0, 1, 9)), /missing vertex/);
  assert.throws(() => sampleParticles(first, undefined, maxParticleCount + 1), /Particle count/);
});

test('translation transports pairs without blur, reordering the destination only once', () => {
  const from = Float64Array.of(5, 4, 1, -2, 0, 3, 1, -9, 2, 8, -1, -4);
  const shift = [30, -12, 8];
  const translated = from.map((value, i) => value + shift[i % 3]);
  const to = Float64Array.from([2, 3, 0, 1].flatMap(index =>
    Array.from(translated.slice(3 * index, 3 * index + 3))));
  const transport = new ParticleTransport(from, to);
  assert.deepEqual(transport.interpolate(0), from);
  assert.deepEqual(transport.interpolate(1), translated);
  assert.deepEqual(transport.interpolate(.5), from.map((value, i) => value + .5 * shift[i % 3]));
  to.fill(7);
  assert.deepEqual(transport.interpolate(1), translated);
  assert.throws(() => transport.interpolate(NaN), /must be finite/);
});

test('the perfect transport minimizes squared displacement over all endpoint permutations', () => {
  const a = Float64Array.of(7, -4, 1, 2, 0, 3, 3, 1, -2, 4, 4, -2, 3, 9, -1);
  const b = Float64Array.of(2, -4, -2, 1, 6, 0, -3, 3, 4, 0, 2, 7, 1, -3, 1);
  const transport = new ParticleTransport(a, b);
  const paired = transport.interpolate(1);
  assert.deepEqual(sortedPoints(paired), sortedPoints(b));
  let minimum = Infinity;
  function compare(prefix, remaining) {
    if (!remaining.length) {
      const positions = Float64Array.from(prefix.flatMap(index => Array.from(b.slice(3 * index, 3 * index + 3))));
      minimum = Math.min(minimum, displacementCost(a, positions));
      return;
    }
    for (const next of remaining) compare([...prefix, next], remaining.filter(index => index !== next));
  }
  compare([], [0, 1, 2, 3, 4]);
  assert.equal(displacementCost(a, paired), minimum);
});

test('unequal point counts share a mass budget and both sampled endpoints remain exact', () => {
  const from = Float64Array.of(-3, 4, 0, 2, 3, 8);
  const to = Float64Array.of(0, -1, 2, 9, 4, 3, 7, 9, -4, -3, 0, 2, 1, 2, 3);
  const transport = new ParticleTransport(from, to);
  assert.deepEqual(transport.interpolate(0), sampleParticles(from, undefined, 5));
  assert.deepEqual(sortedPoints(transport.interpolate(1)), sortedPoints(to));
  assert.equal(transport.interpolate(.23).length, to.length);
  assert.ok(transport.interpolate(.23).every(Number.isFinite));
});

const triangleClouds = [
  Float64Array.of(8, -12, -12, 5, -3, 3, 12, -6, 11, 10, 8, -3, 6, -6, 12),
  Float64Array.of(-7, -5, 0, 7, -2, 2, 6, -8, -12, -9, 13, -13, 0, 3, -10),
  Float64Array.of(-5, 6, -13, 11, 9, -9, 11, 2, -6, 10, -7, 4, 6, -2, 0),
];

function jointCost([a, b, c]) {
  return displacementCost(a, b) + displacementCost(b, c) + displacementCost(c, a);
}

test('joint assignments improve on the best reference star and preserve all three marginals exactly', () => {
  const bestStar = Math.min(...triangleClouds.map((reference, i) => {
    const other = triangleClouds.filter((_, j) => j !== i);
    return jointCost([reference, ...other.map(cloud => new ParticleTransport(reference, cloud).interpolate(1))]);
  }));
  const aligned = alignParticleClouds(triangleClouds);
  assert.equal(bestStar, 2880);
  assert.equal(jointCost(aligned), 2868);
  aligned.forEach((cloud, i) => assert.deepEqual(sortedPoints(cloud), sortedPoints(triangleClouds[i])));
});

test('the joint correspondence is independent of marginal and particle orders', () => {
  const expected = alignParticleClouds(triangleClouds);
  const shuffled = triangleClouds.map(cloud => Float64Array.from([2, 1, 4, 0, 3].flatMap(i =>
    Array.from(cloud.slice(3 * i, 3 * i + 3)))));
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    assert.deepEqual(alignParticleClouds(order.map(i => shuffled[i])), order.map(i => expected[i]));
  }
  const duplicate = alignParticleClouds([shuffled[0], shuffled[1], triangleClouds[0]]);
  assert.deepEqual(duplicate[0], duplicate[2]);
});

test('joint plans preserve world scale, tolerate different counts and reject invalid clouds', () => {
  const aligned = alignParticleClouds(triangleClouds);
  for (const scale of [1e-300, 1e300, 1e307]) {
    const scaled = triangleClouds.map(cloud => cloud.map(value => value * scale));
    assert.deepEqual(alignParticleClouds(scaled), aligned.map(cloud => cloud.map(value => value * scale)));
  }
  const onePoint = Float64Array.of(5, -2, 3);
  const twoPoints = triangleClouds[1].slice(0, 6);
  const uneven = alignParticleClouds([onePoint, twoPoints, triangleClouds[2]]);
  [onePoint, twoPoints, triangleClouds[2]].forEach((cloud, i) => {
    assert.deepEqual(sortedPoints(uneven[i]), sortedPoints(sampleParticles(cloud, undefined, 5)));
  });
  assert.throws(() => alignParticleClouds([onePoint]), /two or three shapes/);
  assert.throws(() => alignParticleClouds([onePoint, Float64Array.of(1, 2, Infinity)]), /finite packed XYZ/);
});
