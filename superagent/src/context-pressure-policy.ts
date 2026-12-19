// Shared by request planning, Router rollover and the read-only policy projection.
export const defaultContextThresholds = { reduce: 0.5, externalize: 0.7, checkpoint: 0.8, compact: 0.9 }
export const routerHandoffThreshold = 0.85
