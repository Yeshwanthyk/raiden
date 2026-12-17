export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:workers") {
    return {
      url: "data:text/javascript,export class DurableObject{};export class WorkerEntrypoint{};export const env={};",
      shortCircuit: true,
    };
  }

  if (specifier === "@earendil-works/pi-codemode/cloudflare") {
    return {
      url: "data:text/javascript,export const createInlineCodemodeSandbox=async()=>{throw new Error('gate unavailable')};",
      shortCircuit: true,
    };
  }

  return next(specifier, context);
}
