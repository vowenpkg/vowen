export function localCiKeelTokenEnvironment(
  environment: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv {
  const token =
    environment['KEEL_API_TOKEN_FOR_CLI_AND_SFW'] ||
    environment['KEEL_API_TOKEN']
  return Object.setPrototypeOf(
    {
      ...environment,
      ...(token ? { KEEL_API_TOKEN_FOR_CLI_AND_SFW: token } : {}),
    },
    null,
  )
}
