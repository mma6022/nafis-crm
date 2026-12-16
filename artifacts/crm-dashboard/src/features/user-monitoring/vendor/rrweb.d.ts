// Minimal ambient types for the vendored rrweb 2.0.0-alpha.4 bundle (t1227).
export const record: (options: Record<string, unknown>) => (() => void) | undefined;
export const Replayer: new (events: unknown[], config?: Record<string, unknown>) => any;
export const EventType: Record<string, number>;
export const IncrementalSource: Record<string, number>;
declare const rrweb: {
  record: typeof record;
  Replayer: typeof Replayer;
  EventType: typeof EventType;
  IncrementalSource: typeof IncrementalSource;
  [k: string]: unknown;
};
export default rrweb;
