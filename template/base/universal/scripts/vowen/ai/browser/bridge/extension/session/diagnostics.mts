export function createBrowserSessionDiagnostics<
  Diagnostics,
  Reconciliation,
>(reconciler: {
  diagnostics(): Diagnostics
  reconcile(): Promise<Reconciliation>
}) {
  return {
    diagnostics: () => reconciler.diagnostics(),
    reconcile: () => reconciler.reconcile(),
  }
}
