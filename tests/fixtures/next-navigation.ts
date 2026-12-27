export const notFound = (): never => {
  throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
};
