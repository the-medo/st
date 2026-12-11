export type Control =
  | { kind: "power"; key: string; label: string; value: boolean }
  | {
      kind: "range";
      key: string;
      label: string;
      value: number | null;
      min: number;
      max: number;
      step: number;
      unit: string;
    }
  | { kind: "color"; key: string; label: string; value: string | null }
  | { kind: "choice"; key: string; label: string; value: string | null; options: string[] }
  | { kind: "button"; key: string; label: string };

export type SensorReading = { label: string; value: string; lastChanged?: string };

export type ConnectedDevice = {
  id: string;
  name: string;
  kind: "light" | "purifier" | "washer";
  available: boolean;
  status: string;
  /** Reported RGB or Home Assistant's RGB preview of the active white temperature. */
  displayColor?: string;
  readings: SensorReading[];
  consumption?: SensorReading[];
  controls: Control[];
};

export type FloorLampLayout = { bulbs: [string, string, string]; arranged: boolean };
export type DeviceDashboardData = { devices: ConnectedDevice[]; floorLamp?: FloorLampLayout };
