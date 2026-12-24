export const within = async <A>(work: Promise<A>, ms: number) => {
  const late = Promise.withResolvers<never>();

  const limit = setTimeout(() => late.reject(new Error("timed out")), ms);

  try {
    return await Promise.race([work, late.promise]);
  } finally {
    clearTimeout(limit);
  }
};
