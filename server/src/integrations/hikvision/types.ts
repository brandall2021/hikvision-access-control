export interface HikvisionClientOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  protocol?: "http" | "https";
  timeoutMs?: number;
}

export interface DeviceInfo {
  model?: string;
  deviceName?: string;
}
