// packages/prim/src/runtime.mts
const defaultLogger = { log(value) {
	process.stdout.write(String(value) + "\n");
} };
function getDefaultLogger() {
	return defaultLogger;
}
/**
* Reject the archived provider integration before source or filesystem work.
*/
function assertStaticDisambiguation(aiDisambiguate) {
	if (aiDisambiguate) throw new Error("AI disambiguation is archived and unsupported by the copied static-only primordial tools. Omit aiDisambiguate or pass false.");
}
export { getDefaultLogger as n, assertStaticDisambiguation as t };
