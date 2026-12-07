import { entrySignature } from "./entryUtils";
import type { ReadonlySequence } from "./metadataSnapshot";
import type { IdPositions } from "../hooks/useIdPositions";

export type MarkedPositionIndex = Map<string, number | number[]>;

export function buildMarkedPositionIndex(
  entries: ReadonlySequence<unknown>,
  filteredIndices: ReadonlySequence<number>,
  limit = 100_000,
): MarkedPositionIndex {
  const index: MarkedPositionIndex = new Map();
  const scanLimit = Math.min(filteredIndices.length, limit);
  const visualPositionById = new Map<number, number>();
  for (let visualIndex = 0; visualIndex < scanLimit; visualIndex++) {
    visualPositionById.set(filteredIndices.at(visualIndex)!, visualIndex);
  }

  for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
    const candidate = entries.at(entryIndex);
    const entry = candidate as { _id?: number } | undefined;
    if (!entry) continue;
    const visualIndex =
      typeof entry._id === "number"
        ? visualPositionById.get(entry._id)
        : visualPositionById.get(entryIndex);
    if (visualIndex === undefined) continue;
    const signature = entrySignature(entry);
    const current = index.get(signature);
    if (current === undefined) {
      index.set(signature, visualIndex);
    } else if (typeof current === "number") {
      index.set(signature, [current, visualIndex]);
    } else {
      current.push(visualIndex);
    }
  }
  return index;
}

export function resolveMarkedPositions(
  index: MarkedPositionIndex | null,
  marksMap: Record<string, string>,
): number[] {
  if (!index) return [];

  const positions: number[] = [];
  for (const signature of Object.keys(marksMap)) {
    const matched = index.get(signature);
    if (matched === undefined) continue;
    if (typeof matched === "number") positions.push(matched);
    else positions.push(...matched);
  }

  positions.sort((a, b) => a - b);
  return positions;
}

export function resolveMarkedPositionsById(
  marksMap: Record<string, string>,
  getIdsBySignature: (
    signature: string,
  ) => number | readonly number[] | undefined,
  visualPositionById: IdPositions,
  limit = 100_000,
): number[] {
  // A restored legacy color and its canonical signature can refer to the same entry.
  const positions = new Set<number>();
  for (const signature of Object.keys(marksMap)) {
    const ids = getIdsBySignature(signature);
    if (ids === undefined) continue;
    const append = (id: number): void => {
      const visualIndex = visualPositionById.get(id);
      if (visualIndex >= 0 && visualIndex < limit) positions.add(visualIndex);
    };
    if (typeof ids === "number") append(ids);
    else for (const id of ids) append(id);
  }
  return Array.from(positions).sort((a, b) => a - b);
}
