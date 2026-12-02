export function localCiVowenTokenEnvironment(
  environment: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv {
  const token = environment['SOCKET_API_TOKEN']
  return Object.setPrototypeOf(
    {
      ...environment,
      ...(token ? { SOCKET_API_TOKEN: token } : {}),
    },
    null,
  )
}
