/** GET system/services.sh */
export type ServiceId =
  | "nanoproxy"
  | "prx_tunnel"
  | "smartdns"
  | "video_optimizer"
  | "data_call";

/** ok = running and observed; down = should be up but is not; off = switched off; unknown = evidence unreadable. */
export type ServiceState = "ok" | "down" | "off" | "unknown";

export interface ServiceHealth {
  id: ServiceId;
  state: ServiceState;
  /** Short machine word: a port, a host, an interface, or `no_cm` / `no_route`. May be empty. */
  detail: string;
}

export interface ServicesResponse {
  success: boolean;
  /** Only services whose init script / binary exists on this box (`data_call` always). */
  services: Array<{ id: string; state: string; detail?: string }>;
}
