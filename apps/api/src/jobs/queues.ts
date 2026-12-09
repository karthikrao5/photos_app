/** Queue names are part of the API/worker contract: both processes create them on start. */
export const Queues = {
  heartbeat: 'system.heartbeat',
} as const;
