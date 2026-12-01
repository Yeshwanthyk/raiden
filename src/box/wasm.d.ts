declare module "unkernel/unkernel.wasm" {
  const kernelModule: WebAssembly.Module;

  export default kernelModule;
}
