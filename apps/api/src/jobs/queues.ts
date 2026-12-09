/** Queue names are part of the API/worker contract: both processes create them on start. */
export const Queues = {
  heartbeat: 'system.heartbeat',
  purgeSessions: 'auth.purge-expired-sessions',
} as const;
