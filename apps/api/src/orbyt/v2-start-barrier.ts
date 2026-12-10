const barriers = new Map<string, Promise<void>>();
export function registerStartBarrier(attemptId: string, fence: number) {
  const key = `${attemptId}:${fence}`;
  let release!: () => void;
  barriers.set(
    key,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  return () => {
    barriers.delete(key);
    release();
  };
}
export async function waitStartBarrier(attemptId: string, fence: number) {
  await barriers.get(`${attemptId}:${fence}`);
}
