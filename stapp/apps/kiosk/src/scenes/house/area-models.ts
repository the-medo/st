import type { AreaModel, LandscapeModel } from "./site";

// The private build registers optional models/areas/<room-id>.ts modules here.
export const areaModels: Record<string, () => AreaModel> = {};

// Older property sources can omit the shared landscape.
export function createLandscape(): LandscapeModel | undefined { return undefined; }
