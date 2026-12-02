import type { AreaModel } from "./site";

// The private build registers optional models/areas/<room-id>.ts modules here.
export const areaModels: Record<string, () => AreaModel> = {};
