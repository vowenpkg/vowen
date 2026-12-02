// A machine-readable completion marker from the actual nested Node test run.
export default async function* consumerReporter(events) {
  let summary
  const failures = []
  for await (const event of events) {
    if (event.type === 'test:summary' && event.data.file === undefined) {
      summary = event.data
    }
    if (event.type === 'test:fail') {
      failures.push({
        name: event.data.name,
        message: event.data.details?.error?.message,
      })
    }
  }
  if (summary) {
    yield (
      JSON.stringify({
        kind: 'vowen-consumer-tests',
        success: summary.success,
        counts: summary.counts,
        failures,
      }) + '\n'
    )
  }
}
