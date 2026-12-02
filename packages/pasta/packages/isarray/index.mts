// Vendored upstream `isarray`; the published ESM contract is a default
// export, and the named form is served too so both import shapes work.
const isArray = Array.isArray
// Rationale: vendored
export default isArray
export { isArray }
