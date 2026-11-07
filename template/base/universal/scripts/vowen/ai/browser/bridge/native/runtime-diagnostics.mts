import {
  browserBridgeStartupFailureDetails,
  writeBrowserBridgeLastFailure,
} from '../diagnostics.mts'

export interface BrowserRuntimeFailure {
  causeCode: string
  message: string
  stage: string
}

export function createBrowserRuntimeClose(
  teardown: (failure?: BrowserRuntimeFailure | undefined) => Promise<void>,
  options: { fatalShutdown?: (() => void) | undefined } = {},
) {
  const { fatalShutdown } = options
  let closing = false
  let automaticStarted = false
  function close(failure?: BrowserRuntimeFailure | undefined): Promise<void> {
    closing = true
    return teardown(failure)
  }
  function automatic(failure?: BrowserRuntimeFailure | undefined): void {
    if (automaticStarted) {
      return
    }
    automaticStarted = true
    void close(failure).catch(() => fatalShutdown?.())
  }
  function failed(
    causeCode: string,
    stage: string,
    operation?: string | undefined,
  ): void {
    automatic({
      causeCode,
      stage,
      message: operation
        ? `Native channel failed during ${operation}.`
        : 'Native channel failed before completing its work.',
    })
  }
  function interrupted(pendingCount: number, stage: string): void {
    if (pendingCount > 0) {
      failed('NATIVE_CHANNEL_INTERRUPTED', stage)
    } else {
      automatic()
    }
  }
  return {
    __proto__: null,
    get closing() {
      return closing
    },
    close,
    failed,
    interrupted,
  }
}

export function recordBrowserRuntimeFailure(
  failure: BrowserRuntimeFailure,
): Promise<void> {
  return writeBrowserBridgeLastFailure({
    ...failure,
    code: 'KEEL_BROWSER_NATIVE_HOST_RUNTIME_FAILED',
    source: 'native-host',
  })
}

export async function finishBrowserRuntimeFailure(
  failure: BrowserRuntimeFailure,
  options: {
    record?: ((failure: BrowserRuntimeFailure) => Promise<void>) | undefined
  } = {},
): Promise<void> {
  const { record } = options
  if (!record) {
    return
  }
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 1000)
    function finish(): void {
      clearTimeout(timer)
      resolve()
    }
    void Promise.resolve()
      .then(() => record(failure))
      .then(finish, finish)
  })
}

export function installBrowserRuntimeCloseListeners(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  interrupted: (stage: string) => void,
  failed: (causeCode: string, stage: string) => void,
): void {
  input.once('end', () => interrupted('native-input-end'))
  input.once('close', () => interrupted('native-input-close'))
  input.on('error', error =>
    failed(
      browserBridgeStartupFailureDetails(error, 'native-input-error')
        .causeCode ?? 'NATIVE_INPUT_ERROR',
      'native-input-error',
    ),
  )
  output.once('close', () => interrupted('native-output-close'))
  output.on('error', error =>
    failed(
      browserBridgeStartupFailureDetails(error, 'native-output-error')
        .causeCode ?? 'NATIVE_OUTPUT_ERROR',
      'native-output-error',
    ),
  )
}
