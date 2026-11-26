/** Rotate exactly half a turn about the vertical axis through the vertex centroid. */
export function halfTurn(positions: Float64Array): Float64Array {
  let x = 0, z = 0;
  const count = positions.length / 3;
  for (let j = 0; j < positions.length; j += 3) {
    x += positions[j] / count;
    z += positions[j + 2] / count;
  }
  const turn = positions.slice();
  for (let j = 0; j < turn.length; j += 3) {
    turn[j] = 2 * x - positions[j];
    turn[j + 2] = 2 * z - positions[j + 2];
  }
  return turn;
}

/** Normalize the same pose weights used by the nonlinear solver for a vertex-linear reference. */
export function linearReference(positions: readonly Float64Array[], weights: readonly number[]): Float64Array {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const result = new Float64Array(positions[0].length);
  for (let i = 0; i < weights.length; i++) {
    if (!weights[i]) continue;
    const w = weights[i] / total;
    if (w === 1) return positions[i];
    const pose = positions[i];
    for (let j = 0; j < pose.length; j++) result[j] += w * pose[j];
  }
  return result;
}
