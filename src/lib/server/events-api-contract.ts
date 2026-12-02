export const EVENT_CATEGORIES = new Set([
  "ACCIDENT", "ROADWORK", "ROAD_CLOSURE", "OBSTRUCTION", "HAZARD",
  "CONGESTION", "WEATHER", "ROAD_SURFACE", "INFRASTRUCTURE_DEFECT", "UNKNOWN"
]);
export const EVENT_STATUSES = new Set(["ACTIVE", "CLEARED", "PLANNED", "UNKNOWN"]);

export type EventBbox = {
  west: number;
  south: number;
  east: number;
  north: number;
  crossesAntimeridian: boolean;
};

export function parseEventBbox(value: string): EventBbox | null {
  const coordinates = value.split(",").map(Number);
  if (
    coordinates.length !== 4 || coordinates.some((coordinate) => !Number.isFinite(coordinate)) ||
    coordinates[0] < -180 || coordinates[0] > 180 ||
    coordinates[2] < -180 || coordinates[2] > 180 ||
    coordinates[1] < -90 || coordinates[1] > 90 ||
    coordinates[3] < -90 || coordinates[3] > 90 ||
    coordinates[1] >= coordinates[3] || coordinates[0] === coordinates[2]
  ) return null;
  return {
    west: coordinates[0],
    south: coordinates[1],
    east: coordinates[2],
    north: coordinates[3],
    crossesAntimeridian: coordinates[0] > coordinates[2]
  };
}

export function parseEventDate(value: string | null, name: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid ${name} date`);
  return parsed;
}

export function parseEventPagination(limitValue: string | null, offsetValue: string | null) {
  const limit = Number(limitValue ?? 500);
  const offset = Number(offsetValue ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    return { error: "limit must be an integer between 1 and 1000." } as const;
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) {
    return { error: "offset must be a non-negative integer no greater than 1000000." } as const;
  }
  return { limit, offset } as const;
}
